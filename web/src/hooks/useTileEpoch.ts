// SPDX-License-Identifier: Apache-2.0

// web/src/hooks/useTileEpoch.ts — the epoch lifetime binding.
// One epoch per tile-layer instance. `epochKey` is opaque: this hook never parses it and
// never decides what makes an epoch new; the party that knows which identities matter
// (location, basemap, …) composes it. A new key means a new epoch; null means no epoch
// (not an empty epoch — the two are different facts).

import { useRef } from 'react';
import { createTileEpoch, type TileEpoch } from '../lib/tileEpoch';

/**
 * One epoch per tile-layer instance.
 *
 * - Returns `null` when `epochKey` is `null` (no layer ⇒ no epoch).
 * - Constructs a NEW `TileEpoch` whenever `epochKey` changes and discards the old one;
 *   no reuse, because `seal()` is one-way.
 * - The returned object's identity is STABLE while `epochKey` is stable.
 *
 * The identity is cached in a ref synchronously so the SAME epoch object (and
 * therefore the SAME `handlers` reference) is returned across re-renders while the
 * key is unchanged, and a different key immediately yields a fresh zeroed epoch.
 */
export function useTileEpoch(epochKey: string | null): TileEpoch | null {
  const cache = useRef<{ key: string | null; epoch: TileEpoch | null }>({
    key: null,
    epoch: null,
  });

  if (epochKey === null) {
    if (cache.current.epoch !== null) {
      cache.current = { key: null, epoch: null };
    }
    return null;
  }

  if (cache.current.key !== epochKey) {
    cache.current = { key: epochKey, epoch: createTileEpoch() };
  }

  return cache.current.epoch;
}
