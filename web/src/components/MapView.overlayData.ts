// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from 'react';
import type { PolygonsOverlayItem } from '../types/results';
import { getHealth, getPolygonsOverlay } from '../api/endpoints';
import { compute2xBboxBounds } from '../lib/mapBounds';
import { resolveExtent } from '../lib/extentReady';
import type { IdentifyHit } from '../lib/identifyPolygon';
import { padBoundsIfDegenerate, unionBounds } from './MapView.helpers';
import i18n from '../lib/i18n';

/** The list (overlay) surface's data source, identify state and derived extent. */
export function useOverlayData({
  surface,
  isOpen,
  listId,
  kind,
  setParityFromHealth,
}: {
  surface: 'location' | 'overlay';
  isOpen: boolean;
  listId: string;
  kind: 'polygons' | undefined;
  setParityFromHealth: (parityState: string) => void;
}) {
  // Overlay data source: features, settled list id, loading and error state. The identify state and click seam
  // follow below.
  const [overlayFeatures, setOverlayFeatures] = useState<PolygonsOverlayItem[]>([]);
  const [featuresSettledListId, setFeaturesSettledListId] = useState<string | null>(null);
  const [overlayLoading, setOverlayLoading] = useState(false);
  const [overlayError, setOverlayError] = useState<string | null>(null);

  useEffect(() => {
    if (surface !== 'overlay' || !isOpen) return;
    let active = true;
    setOverlayFeatures([]);
    setFeaturesSettledListId(null);
    setOverlayError(null);
    setOverlayLoading(false);
    // A new list, reopen or refetch clears any identify card: a stale card names a location the user is no
    // longer pointing at.
    setIdentified(null);

    const run = async () => {
      getHealth()
        .then((h) => {
          if (active && h?.parity_state) setParityFromHealth(h.parity_state);
        })
        .catch(() => {});
      try {
        setOverlayLoading(true);
        const resp = await getPolygonsOverlay(listId);
        if (!active) return;
        setOverlayFeatures(resp.features);
        setFeaturesSettledListId(listId);
      } catch (err) {
        if (!active) return;
        setOverlayError(err instanceof Error ? err.message : i18n.t('overlay.loadFailed', { ns: 'map' }));
      } finally {
        if (active) setOverlayLoading(false);
      }
    };

    run();
    return () => {
      active = false;
    };
  }, [surface, isOpen, listId, kind]);

  // Identify state: never non-null with an empty hits array (`[]` maps to null); stepIdentify cycles `(index +
  // 1) % len`.
  const [identified, setIdentified] = useState<{ hits: IdentifyHit[]; index: number } | null>(null);
  const onIdentify = (hits: IdentifyHit[]) => {
    setIdentified(hits.length ? { hits, index: 0 } : null);
  };
  const activeLocationId = identified ? identified.hits[identified.index].locationId : null;
  const stepIdentify = () => {
    if (!identified || identified.hits.length <= 1) return;
    setIdentified({
      hits: identified.hits,
      index: (identified.index + 1) % identified.hits.length,
    });
  };
  // Derived identify-card values (a single read of state; hits is never empty when non-null).
  const identifyHits = identified ? identified.hits : [];
  const identifyIndex = identified ? identified.index : 0;
  const identifyCurrent = identifyHits.length > 0 ? identifyHits[identifyIndex] : null;
  const showIdentify = identified !== null && identifyHits.length > 0;

  // Overlay bounds: unionBounds + padBoundsIfDegenerate over compute2xBboxBounds of every mappable feature, not
  // the single-location extent path.
  const overlayMappableCount = useMemo(
    () => overlayFeatures.filter((f) => f.geometry_geojson != null).length,
    [overlayFeatures],
  );
  const overlayBounds = useMemo(() => {
    if (overlayMappableCount === 0) return null;
    const boundsList = overlayFeatures
      .filter((f) => f.geometry_geojson != null)
      .map((f) => compute2xBboxBounds(f.geometry_geojson));
    return padBoundsIfDegenerate(unionBounds(boundsList));
  }, [overlayFeatures, overlayMappableCount]);
  const overlayExtentBelongsToList = featuresSettledListId === listId;
  const overlayExtent = useMemo(
    () => resolveExtent({
      bounds: overlayBounds,
      centroid: null,
      settled: !overlayLoading && !overlayError && overlayExtentBelongsToList,
    }),
    [overlayBounds, overlayLoading, overlayError, overlayExtentBelongsToList],
  );
  const overlayExtentReady = overlayExtent.ready && overlayExtent.source === 'bounds';
  const overlayExtentTerminalInvalid =
    !overlayLoading &&
    !overlayError &&
    overlayFeatures.length > 0 &&
    overlayMappableCount > 0 &&
    overlayExtent.ready &&
    overlayExtent.source !== 'bounds';

  return {
    overlayFeatures,
    overlayLoading,
    overlayError,
    setIdentified,
    onIdentify,
    activeLocationId,
    stepIdentify,
    identifyHits,
    identifyIndex,
    identifyCurrent,
    showIdentify,
    overlayMappableCount,
    overlayBounds,
    overlayExtentReady,
    overlayExtentTerminalInvalid,
  };
}

export type OverlayData = ReturnType<typeof useOverlayData>;
