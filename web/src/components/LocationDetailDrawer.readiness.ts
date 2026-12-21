// SPDX-License-Identifier: Apache-2.0

// Capture-readiness wiring of the location detail drawer: the one publisher, the substrate
// writer and the tile-epoch mount.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCaptureReadinessSource, INITIAL_READINESS_SOURCES } from '../hooks/useCaptureReadinessSource';
import { useTileEpoch } from '../hooks/useTileEpoch';
import { fetchCaptureReadinessConfig } from '../lib/captureReadinessConfig';
import type { ReadinessSubstrate } from '../lib/captureWait';
import type { AnalysisReadyState } from '../lib/captureReady';
import type { TileEpoch } from '../lib/tileEpoch';

/**
 * Owns the readiness source cell and the single publisher. Every wake source calls the
 * publisher, so a wake is by construction the same event as a write.
 */
export function useDrawerReadinessPublisher() {
  const source = useCaptureReadinessSource(INITIAL_READINESS_SOURCES);
  // `publishReadinessNow` has an empty dependency array, so it reads `publishRef.current`
  // (the hook's `publishReadiness`, written by an effect) rather than a render-scope value.
  const publishRef = useRef(source.publishReadiness);
  useEffect(() => {
    publishRef.current = source.publishReadiness;
  }, [source.publishReadiness]);

  // The substrate starts in the honest pre-publish state: nothing resolved, no tile layer yet.
  const substrateRef = useRef<ReadinessSubstrate>({
    basemap: 'PENDING',
    tileLayerAbsence: 'TRANSIENT_CONFIG_LOADING',
    basemapId: null,
  });
  // Holds the derived analysis state; initially NOT_REQUESTED.
  const analysisRef = useRef<AnalysisReadyState>('NOT_REQUESTED');
  // The epoch is held in a ref and never read from render scope: the publisher has an empty
  // dependency array, so a render-scope `epoch` would be captured once and keep publishing
  // the old sealed reader after a change.
  const epochRef = useRef<TileEpoch | null>(null);
  // The basemap half of the epoch key, tracked in state from the published substrate
  // (`basemapId` is an input to the key, never the key itself).
  const [basemapId, setBasemapId] = useState<string | null>(null);

  // The one publisher. It defines no reader, and every field it publishes comes from a ref.
  const publishReadinessNow = useCallback((): void => {
    const substrate = substrateRef.current;
    // A null reader while a tile layer is mounted (`tileLayerAbsence === 'NONE'`) is a wiring
    // error, not a readiness state: it emits a distinct diagnostic, never a refusal.
    if (substrate.tileLayerAbsence === 'NONE' && !epochRef.current?.reader) {
      console.error(
        'PDF readiness: the tile reader is null while a tile layer is mounted (tileLayerAbsence === NONE); the epoch tile wiring is missing',
      );
    }
    publishRef.current({
      tileLayerAbsence: substrate.tileLayerAbsence,
      basemap: substrate.basemap,
      analysis: analysisRef.current,
      reader: epochRef.current?.reader ?? null,
    });
  }, []);

  // Prime the runtime budget fetch at mount; the value is read at click time by
  // `resolveCaptureReadinessBudgetMs()`, never as part of a publish.
  useEffect(() => {
    fetchCaptureReadinessConfig().catch(() => {});
  }, []);

  // The substrate writer. A ref write without a publish is a silent change, so the publisher
  // runs immediately. The unrepresentable pair (basemap RESOLVED with a null basemapId) is
  // caught at runtime, loudly.
  const handleReadinessSubstrate = useCallback((s: ReadinessSubstrate): void => {
    if (s.basemap === 'RESOLVED' && s.basemapId === null) {
      console.error(
        'PDF readiness: the substrate says basemap=RESOLVED with basemapId=null, which cannot happen; the basemap wiring is broken',
      );
    }
    substrateRef.current = s;
    setBasemapId(s.basemapId ?? null);
    publishReadinessNow();
  }, [publishReadinessNow]);

  return { source, analysisRef, epochRef, basemapId, publishReadinessNow, handleReadinessSubstrate };
}

/**
 * Mounts the tile epoch for the location. The epoch key composes every identity whose change
 * must start a new epoch: the location (a different area means different tiles) and the
 * basemap (Leaflet recreates the layer on a basemap change, so the old epoch describes tiles
 * that no longer exist). It is null when there is no layer (absent is not empty).
 */
export function useDrawerTileEpoch(
  hasGeometry: boolean,
  locationId: number,
  basemapId: string | null,
  epochRef: { current: TileEpoch | null },
  publishReadinessNow: () => void,
): TileEpoch | null {
  const epochKey = hasGeometry && basemapId ? `${locationId}::${basemapId}` : null;
  // `useTileEpoch` caches on the key and returns the same object and handlers while the key
  // is stable, which the host's by-reference handler rebinding relies on.
  const epoch = useTileEpoch(epochKey);
  useEffect(() => {
    epochRef.current = epoch;
    // A new epoch arriving, or one leaving, is a readiness-source change. The publisher is the
    // one place a reader change surfaces: without this publish, a cell whose last publish
    // predates the epoch would keep reporting `reader: null` and silently re-close the gate.
    publishReadinessNow();
  }, [epoch, publishReadinessNow]);
  return epoch;
}
