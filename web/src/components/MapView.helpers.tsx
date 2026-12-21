// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useMemo, useRef } from 'react';
import { useMap, useMapEvents } from '../lib/rleaflet';
import type { PolygonsOverlayItem } from '../types/results';
import type { LatLngBounds } from '../lib/mapBounds';
import { identifyAt, type IdentifyHit } from '../lib/identifyPolygon';
import { readViewportBounds, type TileViewportBounds } from './MapView.tileStatus';

/** Overlay bounds union. */
export function unionBounds(boundsList: Array<LatLngBounds | null>): LatLngBounds | null {
  const valid = boundsList.filter((b): b is LatLngBounds => b !== null);
  if (valid.length === 0) return null;
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const [[s, w], [n, e]] of valid) {
    if (s < minLat) minLat = s;
    if (w < minLon) minLon = w;
    if (n > maxLat) maxLat = n;
    if (e > maxLon) maxLon = e;
  }
  return [[minLat, minLon], [maxLat, maxLon]];
}

export function padBoundsIfDegenerate(bounds: LatLngBounds | null): LatLngBounds | null {
  if (!bounds) return null;
  let [[s, w], [n, e]] = bounds;
  if (s === n) {
    s -= 0.01;
    n += 0.01;
  }
  if (w === e) {
    w -= 0.01;
    e += 0.01;
  }
  return [[s, w], [n, e]];
}

/** The map-fit component, reused for both surfaces. */
export const FitBounds: React.FC<{ bounds: LatLngBounds }> = ({ bounds }) => {
  const map = useMap();
  const boundsStr = `${bounds[0][0]},${bounds[0][1]},${bounds[1][0]},${bounds[1][1]}`;
  const fired = useRef(false);

  useEffect(() => {
    fired.current = false;
  }, [boundsStr]);

  useEffect(() => {
    if (!fired.current) {
      map.fitBounds(bounds, { animate: false });
      fired.current = true;
    }
  }, [map, bounds, boundsStr]);
  return null;
};

/** Opens the map on a given view, once (the all-locations map on a return from a Location Map). */
export const RestoreView: React.FC<{ center: [number, number]; zoom: number }> = ({ center, zoom }) => {
  const map = useMap();
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    map.setView(center, zoom, { animate: false });
    fired.current = true;
  }, [map, center, zoom]);
  return null;
};

interface IdentifyClickSubscriberProps {
  features: PolygonsOverlayItem[];
  onIdentify: (hits: IdentifyHit[]) => void;
}

/**
 * Map-level click seam: a single map click is resolved against the whole features array via the pure
 * `identifyAt` resolver, with no per-feature layer handlers.
 */
export const IdentifyClickSubscriber: React.FC<IdentifyClickSubscriberProps> = ({ features, onIdentify }) => {
  const handlers = useMemo(
    () => ({ click: (e: any) => onIdentify(identifyAt(features, e.latlng)) }),
    [features, onIdentify],
  );
  useMapEvents(handlers);
  return null;
};

// ZoomTracker publishes zoom, viewport and centre latitude from ONE map read in ONE React batch (zoomend,
// moveend, whenReady). centerLat is the per-gesture view operand: it tracks panning (moveend), never a stale
// mapCenter.
export function ZoomTracker(
  { onZoom, onViewport, onCenterLat }: { onZoom: (z: number) => void; onViewport: (bounds: TileViewportBounds | null) => void; onCenterLat: (lat: number) => void },
) {
  const map = useMapEvents({
    zoomend: () => {
      onZoom(map.getZoom());
      onViewport(readViewportBounds(map));
      onCenterLat(map.getCenter().lat);
    },
    moveend: () => {
      onViewport(readViewportBounds(map));
      onCenterLat(map.getCenter().lat);
    },
  });

  useEffect(() => {
    map.whenReady(() => {
      onZoom(map.getZoom());
      onViewport(readViewportBounds(map));
      onCenterLat(map.getCenter().lat);
    });
  }, [map, onZoom, onViewport, onCenterLat]);

  return null;
}

export function sameYears(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort((p, q) => p - q);
  const y = [...b].sort((p, q) => p - q);
  return x.every((v, i) => v === y[i]);
}

export function sameRange(
  a: { start: string; end: string } | null,
  b: { start: string; end: string } | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.start === b.start && a.end === b.end;
}
