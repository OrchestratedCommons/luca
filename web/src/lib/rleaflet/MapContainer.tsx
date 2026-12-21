// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import * as L from 'leaflet';
import { MapContext } from './context';

interface MapContainerProps {
  center?: L.LatLngExpression;
  zoom?: number;
  maxZoom?: number;
  /** Render unadorned vector layers through Leaflet's canvas renderer instead
   *  of the default SVG. Optional & additive: defaults to the SVG behaviour, so
   *  every existing mount is unchanged. Applied ONLY to the PDF capture root in
   *  LocationBoundaryMap, so the boundary vector rasterises through the SAME canvas
   *  mechanism html2canvas is already correct on. */
  preferCanvas?: boolean;
  /** Suppress Leaflet's default zoom control AT THE
   *  MAP OPTIONS (zoomControl: false), never by stylesheet. A control hidden by CSS still
   *  exists, still takes focus, and still moves when the library updates. Defaults to
   *  Leaflet's own default (true) so every existing mount is unchanged; the surface
   *  that owns a rail (MapView) passes false and provides its own rail buttons. */
  zoomControl?: boolean;
  /** Called once the Leaflet map is created, so the
   *  owning mount can drive zoom / fitBounds through the rail. Optional: a mount that
   *  passes nothing behaves identically.
   *
   *  The callback is ALSO called with `null` from the creation
   *  effect's CLEANUP (teardown), immediately before `leafletMap.remove()`. The owning
   *  surface holds the instance in `useState<L.Map|null>` and passes it to MapRail; if
   *  teardown did not signal, the surface would keep pointing at a destroyed map and the
   *  rail's zoom/fit buttons — ENABLED because `map` is non-null — would throw inside
   *  Leaflet on the next click (StrictMode double-invoke, keyed re-render, route change
   *  while the surface stays mounted). Signalling null lets the surface clear its state
   *  so the rail disables. `(map: L.Map | null)` — the union is the contract. */
  onMapReady?: (map: L.Map | null) => void;
  style?: CSSProperties;
  children?: ReactNode;
}

export function MapContainer({ center, zoom, maxZoom, preferCanvas, zoomControl, onMapReady, style, children }: MapContainerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const onMapReadyRef = useRef(onMapReady);
  onMapReadyRef.current = onMapReady;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const leafletMap = L.map(container, {
      ...(maxZoom !== undefined ? { maxZoom } : {}),
      ...(preferCanvas ? { preferCanvas: true } : {}),
      ...(zoomControl === false ? { zoomControl: false } : {}),
    });

    if (center !== undefined && zoom !== undefined) {
      leafletMap.setView(center, zoom);
    } else {
      leafletMap.setView([0, 0], 2);
    }

    setMap(leafletMap);
    onMapReadyRef.current?.(leafletMap);

    return () => {
      // Teardown signal BEFORE remove(): the owner's setLeafletMap receives
      // null so its state no longer points at a destroyed instance, and the rail's
      // `disabled={!map}` re-engages. Order matters — the map must still be a valid
      // object when the parent's setState reacts (it is; remove() has not run yet).
      onMapReadyRef.current?.(null);
      leafletMap.remove();
      setMap(null);
    };
    // Initial map creation only; remounts are handled by React key changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!map || maxZoom === undefined) return;
    map.setMaxZoom(maxZoom);
  }, [map, maxZoom]);

  return (
    <>
      <div ref={containerRef} style={style} />
      {map ? <MapContext.Provider value={map}>{children}</MapContext.Provider> : null}
    </>
  );
}
