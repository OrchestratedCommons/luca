// SPDX-License-Identifier: Apache-2.0
//
// The live view (zoom and centre latitude) a Live zoom chip reads from ONE map instance, extracted from LocationBoundaryMap
// so its cleanup is testable. whenReady registers a one-shot 'load' listener on a map that has not loaded, and
// the cleanup must remove it too (not only 'zoomend moveend'), or a map replaced or unmounted before loading could write a stale view later.
// MapView's ZoomTracker computes the same values from inside its MapContainer; this
// hook is the candidate single home.

import { useEffect, useState } from 'react';
import type { Map as LeafletMap } from 'leaflet';

export interface MapLiveView {
  zoom: number | null;
  centerLat: number;
}

export function useMapLiveView(map: LeafletMap | null): MapLiveView {
  const [zoom, setZoom] = useState<number | null>(null);
  const [centerLat, setCenterLat] = useState(0);
  useEffect(() => {
    // A test double without Leaflet's event API reports no live view rather than throwing.
    if (!map || typeof map.on !== 'function') return;
    const read = () => {
      setZoom(map.getZoom());
      setCenterLat(map.getCenter().lat);
    };
    map.whenReady(read);
    map.on('zoomend moveend', read);
    return () => {
      map.off('zoomend moveend', read);
      map.off('load', read);
    };
  }, [map]);
  return { zoom, centerLat };
}
