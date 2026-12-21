// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type * as L from 'leaflet';

export const MapContext = createContext<L.Map | null>(null);
export const PaneContext = createContext<string | undefined>(undefined);

export function useMap(): L.Map {
  const map = useContext(MapContext);
  if (!map) {
    throw new Error('rleaflet: useMap must be used within <MapContainer>.');
  }
  return map;
}

export function useMapEvents<T extends L.LeafletEventHandlerFnMap>(handlers: T): L.Map {
  const map = useMap();

  useEffect(() => {
    map.on(handlers);
    return () => {
      map.off(handlers);
    };
  }, [map, handlers]);

  return map;
}

/**
 * The live zoom, or `null` outside a `<MapContainer>`. NULL IS A FIRST-CLASS STATE:
 * MapLayers is deliberately mountable without a map (jsdom register suite), and a
 * throwing hook there would convert a rendering question into a suite failure.
 *
 * Reads `MapContext` directly (never via `useMap`, which throws) and returns `null`
 * when the context is null; when non-null, returns `map.getZoom()` and re-renders on
 * `zoomend`/`zoom`, unsubscribing on unmount. Hook order is unconditional — the
 * internal `useEffect` no-ops when the map is null.
 */
export function useMapZoom(): number | null {
  const map = useContext(MapContext);
  const [zoom, setZoom] = useState<number | null>(() => (map ? map.getZoom() : null));

  useEffect(() => {
    if (!map) return;
    const sync = () => setZoom(map.getZoom());
    map.on('zoom', sync);
    map.on('zoomend', sync);
    sync();
    return () => {
      map.off('zoom', sync);
      map.off('zoomend', sync);
    };
  }, [map]);

  return zoom;
}

/**
 * `window.devicePixelRatio || 1`, held in STATE and driven by a `matchMedia`
 * `(resolution: <dpr>dppx)` `change` listener that RE-ARMS after every change. Reading
 * `window.devicePixelRatio` during render does not resubscribe, so browser zoom or a
 * display migration would leave a DPR-derived fact stale; holding it in state re-renders
 * the consumer on change. The query string embeds the current DPR, so a one-shot
 * listener would be a one-shot fix — the listener re-arms at the new resolution.
 * Consumer: the PDF export's sub-pixel presence disclosure (lib/subPixelPresence.ts),
 * whose cell pitch is measured in DEVICE pixels.
 *
 * Where `matchMedia` is unavailable (jsdom), DPR is read once and re-synced on `resize`
 * — never silently pinned, never polled.
 *
 * DPR must NEVER be read once and frozen: an early return when `matchMedia` is missing
 * or `mql.addEventListener` is not a function would delete the `resize`-based resync,
 * and a stale DPR is a wrong measurement. Every path below ends with a resync: the
 * modern `addEventListener`, the legacy `addListener`, or a `resize` listener + polling
 * fallback.
 */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState<number>(() =>
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const sync = () => setDpr(window.devicePixelRatio || 1);
    const makeMql = () => window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    const onResize = sync; // belt-and-suspenders: a display migration / zoom change can
    // alter DPR without a resolution media query firing in every browser.

    let mql: MediaQueryList | null = null;
    if (typeof window.matchMedia === 'function') mql = makeMql();

    // Preferred — the modern `MediaQueryList` `change` listener, re-armed at the new
    // resolution. Requires both `matchMedia` AND `addEventListener`.
    if (mql && typeof mql.addEventListener === 'function') {
      const onMqlChange = () => {
        sync();
        // re-arm: the query string embeds the CURRENT dpr, so the next change is heard
        // at the new resolution, not the old one.
        if (typeof mql!.removeEventListener === 'function') mql!.removeEventListener('change', onMqlChange);
        mql = makeMql();
        mql.addEventListener('change', onMqlChange);
      };
      mql.addEventListener('change', onMqlChange);
      window.addEventListener('resize', onResize);
      return () => {
        if (mql && typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onMqlChange);
        window.removeEventListener('resize', onResize);
      };
    }

    // Legacy — `MediaQueryList.addListener` (older WebKit). Same re-arm discipline.
    if (mql && typeof (mql as unknown as { addListener?: (cb: () => void) => void }).addListener === 'function') {
      const onMqlChange = () => {
        sync();
        const legacy = mql as unknown as { removeListener?: (cb: () => void) => void; addListener: (cb: () => void) => void };
        if (typeof legacy.removeListener === 'function') legacy.removeListener(onMqlChange);
        mql = makeMql();
        (mql as unknown as { addListener: (cb: () => void) => void }).addListener(onMqlChange);
      };
      (mql as unknown as { addListener: (cb: () => void) => void }).addListener(onMqlChange);
      window.addEventListener('resize', onResize);
      return () => {
        const legacy = mql as unknown as { removeListener?: (cb: () => void) => void };
        if (legacy && typeof legacy.removeListener === 'function') legacy.removeListener(onMqlChange);
        window.removeEventListener('resize', onResize);
      };
    }

    // No media-query event surface at all (legacy / jsdom stub): `resize` listener +
    // a polling fallback so DPR is never frozen. Fail-toward-painting in DIRECTION.
    window.addEventListener('resize', onResize);
    const interval = window.setInterval(sync, 1000);
    return () => {
      window.removeEventListener('resize', onResize);
      window.clearInterval(interval);
    };
  }, []);

  return dpr;
}

export type LayerUpdateAction = 'recreate' | void;

interface UseLeafletLayerOptions<TLayer extends L.Layer, TProps> {
  props: TProps;
  createLayer: (props: TProps, paneName: string | undefined) => TLayer;
  updateLayer: (
    layer: TLayer,
    prevProps: TProps,
    nextProps: TProps,
    paneName: string | undefined,
  ) => LayerUpdateAction;
  getEventHandlers?: (props: TProps) => L.LeafletEventHandlerFnMap | undefined;
}

export function useLeafletLayer<TLayer extends L.Layer, TProps>({
  props,
  createLayer,
  updateLayer,
  getEventHandlers,
}: UseLeafletLayerOptions<TLayer, TProps>): void {
  const map = useMap();
  const paneName = useContext(PaneContext);

  const layerRef = useRef<TLayer | null>(null);
  const prevPropsRef = useRef<TProps | null>(null);
  const handlersRef = useRef<L.LeafletEventHandlerFnMap | undefined>(undefined);
  const latestPropsRef = useRef(props);
  const createLayerRef = useRef(createLayer);
  const updateLayerRef = useRef(updateLayer);
  const getEventHandlersRef = useRef(getEventHandlers);

  latestPropsRef.current = props;
  createLayerRef.current = createLayer;
  updateLayerRef.current = updateLayer;
  getEventHandlersRef.current = getEventHandlers;

  useEffect(() => {
    const layer = createLayerRef.current(latestPropsRef.current, paneName);

    // Bind handlers BEFORE `map.addLayer`. `addLayer` starts tile
    // loading, so binding afterwards on the create path lets the first batch's
    // `tileloadstart` fire before the tracker is listening — a missed start is then
    // invisible forever (`captureReady.ts` no-ops on a never-registered key, so
    // `started === 0` permanently and it returns `NOT_STARTED`).
    // `Evented.on` is independent of map membership, so binding a detached layer is
    // ordinary practice and strictly more correct for every consumer.
    const handlers = getEventHandlersRef.current?.(latestPropsRef.current);
    if (handlers) {
      layer.on(handlers);
    }
    handlersRef.current = handlers;

    map.addLayer(layer);

    layerRef.current = layer;
    prevPropsRef.current = latestPropsRef.current;

    return () => {
      const currentLayer = layerRef.current;
      if (!currentLayer) return;

      const currentHandlers = handlersRef.current;
      if (currentHandlers) {
        currentLayer.off(currentHandlers);
      }
      map.removeLayer(currentLayer);

      layerRef.current = null;
      prevPropsRef.current = null;
      handlersRef.current = undefined;
    };
  }, [map, paneName]);

  useEffect(() => {
    const layer = layerRef.current;
    const prevProps = prevPropsRef.current;
    if (!layer || prevProps === null) return;

    const action = updateLayerRef.current(layer, prevProps, props, paneName);

    if (action === 'recreate') {
      const oldHandlers = handlersRef.current;
      if (oldHandlers) {
        layer.off(oldHandlers);
      }
      map.removeLayer(layer);

      const recreated = createLayerRef.current(props, paneName);
      // Same bind-before-add ordering on the recreate path, or the
      // basemap-change epoch inherits the identical first-batch defect.
      const recreatedHandlers = getEventHandlersRef.current?.(props);
      if (recreatedHandlers) {
        recreated.on(recreatedHandlers);
      }
      handlersRef.current = recreatedHandlers;

      map.addLayer(recreated);
      layerRef.current = recreated;
      prevPropsRef.current = props;
      return;
    }

    const prevHandlers = handlersRef.current;
    const nextHandlers = getEventHandlersRef.current?.(props);
    if (prevHandlers !== nextHandlers) {
      if (prevHandlers) {
        layer.off(prevHandlers);
      }
      if (nextHandlers) {
        layer.on(nextHandlers);
      }
      handlersRef.current = nextHandlers;
    }

    prevPropsRef.current = props;
  }, [props, paneName, map]);
}
