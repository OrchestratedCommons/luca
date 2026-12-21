// SPDX-License-Identifier: Apache-2.0

// web/src/hooks/useCaptureReadinessSource.ts — one cell, one reader, one publisher.
// The hook owns a `useRef` cell and ONE `readReadiness` that returns it.
// The drawer owns ONE `publishReadinessNow()` that composes a fresh `ReadinessSources`
// from refs and writes it into that cell. Every wake source calls that one publisher,
// so a wake is, by construction, the same event as a write.

import { useCallback, useRef } from 'react';
import type { ReadinessSources } from '../lib/captureWait';

/** The initial `ReadinessSources`. `reader: null` is correct and not a placeholder:
 *  before the layer exists there is no epoch, and `captureWait.ts` handles `null` by
 *  substituting `EMPTY_TILE_EPOCH` — absent and empty are different facts. */
export const INITIAL_READINESS_SOURCES: ReadinessSources = {
  basemap: 'PENDING',
  tileLayerAbsence: 'TRANSIENT_CONFIG_LOADING',
  analysis: 'NOT_REQUESTED',
  reader: null,
};

export interface CaptureReadinessSource {
  publishReadiness: (next: ReadinessSources) => void;
  readReadiness: () => ReadinessSources;
  subscribeReadiness: (cb: () => void) => () => void;
}

export function useCaptureReadinessSource(initial: ReadinessSources): CaptureReadinessSource {
  const cellRef = useRef<ReadinessSources>(initial);
  const listenersRef = useRef<Set<() => void>>(new Set());

  // The ONE reader in the system. Empty deps — there is no render value to go stale.
  const readReadiness = useCallback((): ReadinessSources => cellRef.current, []);

  // write-then-notify, over a snapshot copy of the listener set, isolating each throw.
  const publishReadiness = useCallback((next: ReadinessSources): void => {
    cellRef.current = next;
    const listeners = Array.from(listenersRef.current);
    for (const cb of listeners) {
      try {
        cb();
      } catch {
        // Isolate each listener's throw so one bad subscriber cannot block the rest
        // (or the publisher). Subscribers are the wait's `evaluate`, which has its own
        // try/catch — a throw here must not corrupt the cell write that already happened.
      }
    }
  }, []);

  const subscribeReadiness = useCallback((cb: () => void): (() => void) => {
    listenersRef.current.add(cb);
    return () => {
      listenersRef.current.delete(cb);
    };
  }, []);

  return { publishReadiness, readReadiness, subscribeReadiness };
}
