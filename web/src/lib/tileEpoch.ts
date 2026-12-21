// SPDX-License-Identifier: Apache-2.0

// ═══ web/src/lib/tileEpoch.ts — THE TILE EPOCH OWNER ═══
// This module OWNS the FULL tracker object
// (`createTileEpochTracker`, captureReady.ts) and exposes a `TileEpoch` whose
// `reader` is the ONLY thing the capture-wait consumer ever sees (`captureWait.ts`).
//
//   - The epoch seals on the Leaflet layer's `load` event.
//   - `state()` is NEVER called — the epoch does not latch.
//   - One epoch per tile-layer instance; `seal()` is one-way.
//   - The three tile handlers forward the Leaflet event UNMODIFIED.
//     Two distinct defects are kept apart with two distinct witnesses:
//       (a) MALFORMATION  — rejected at the gate; witness is `malformed` rising.
//       (b) IDENTITY       — accepted but never reconciled; witness is `pending`
//                            never returning to 0 (and `malformed` stays 0).

import { createTileEpochTracker } from './captureReady';
import type { TileEpochSnapshot, TileEventLike } from './captureReady';
import type { TileEpochReader } from './captureWait';

/** The Leaflet events the epoch binds. `load` is the SEAL trigger. `tileabort` and `tileunload`
 *  are bound too: a tile Leaflet discards while loading must leave the pending
 *  set, or the epoch never settles again after a zoom made while tiles were still loading. */
export interface TileEpochHandlers {
  tileloadstart: (e: TileEventLike) => void;
  tileload: (e: TileEventLike) => void;
  tileerror: (e: TileEventLike) => void;
  tileabort: (e: TileEventLike) => void;
  tileunload: (e: TileEventLike) => void;
  load: () => void;
}

export interface TileEpoch {
  /** IDENTITY-STABLE for the epoch's whole life. Bind this object once. */
  readonly handlers: TileEpochHandlers;
  /** The ONLY thing the capture-wait consumer sees. Satisfies TileEpochReader (captureWait.ts). */
  readonly reader: TileEpochReader;
  /** Diagnostics for the acceptance suite; never a control-flow input. */
  snapshot(): TileEpochSnapshot;
}

export function createTileEpoch(): TileEpoch {
  // The tracker is closed over and NEVER exposed — that is how "the consumer sees the reader
  // only" becomes structural rather than a convention.
  const tracker = createTileEpochTracker();

  // Created ONCE per epoch and never re-created: rleaflet/context.tsx
  // compares handler maps BY REFERENCE and rebinds when they differ. `load` is
  // idempotent because `seal()` is (`sealed = true`).
  const handlers: TileEpochHandlers = {
    // Forward the Leaflet event object UNMODIFIED. No cloning, no
    // normalising, no reconstruction — a "tidied" event produces an epoch that never
    // advances with no error (`keyOf`/`accept` in captureReady.ts).
    tileloadstart: (e: TileEventLike) => tracker.handlers.tileloadstart(e),
    tileload: (e: TileEventLike) => tracker.handlers.tileload(e),
    tileerror: (e: TileEventLike) => tracker.handlers.tileerror(e),
    // A tile aborted (zoom changed mid-load) or unloaded is no longer pending.
    tileabort: (e: TileEventLike) => tracker.handlers.tileabort(e),
    tileunload: (e: TileEventLike) => tracker.handlers.tileunload(e),
    // The layer's `load` seals the epoch.
    load: () => tracker.seal(),
  };

  // A stable object exposing `snapshot()` only, so nothing downstream can reach
  // `seal`/`state` even by accident (frozen boundary).
  const reader: TileEpochReader = {
    snapshot: () => tracker.snapshot(),
  };

  return {
    handlers,
    reader,
    snapshot: () => tracker.snapshot(),
  };
}
