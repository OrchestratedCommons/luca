// SPDX-License-Identifier: Apache-2.0

import { useCallback, useMemo, useState } from 'react';
import type { MapLayer } from '../lib/prefs';

export type TileCoords = { z: number; x: number; y: number };
export type TileViewportBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export function readViewportBounds(map: any): TileViewportBounds | null {
  try {
    const bounds = map?.getBounds?.();
    if (!bounds) return null;
    if (
      typeof bounds.getSouth !== 'function'
      || typeof bounds.getWest !== 'function'
      || typeof bounds.getNorth !== 'function'
      || typeof bounds.getEast !== 'function'
    ) {
      return null;
    }
    return {
      south: bounds.getSouth(),
      west: bounds.getWest(),
      north: bounds.getNorth(),
      east: bounds.getEast(),
    };
  } catch {
    return null;
  }
}

export type BasemapTileStatus = 'ok' | 'error' | 'no-coverage' | 'unknown';
export type TileFinding = {
  coords: TileCoords | null;
  hasLoaded: boolean;
  hasError: boolean;
  hasNoCoverage: boolean;
};
export type TileStatusSlot = {
  epoch: number;
  findings: Record<string, TileFinding>;
};

type TileContext = {
  layer: MapLayer;
  temporalTileUrl: string | null;
  imageryYearSafe: string | null;
};

function tileContextKey(context: TileContext): string {
  return `${context.layer}|${context.temporalTileUrl ?? ''}|${context.imageryYearSafe ?? ''}`;
}

function tileFindingKey(coords: TileCoords | null): string {
  return coords ? `${coords.z}/${coords.x}/${coords.y}` : '__unscoped__';
}

function emptyTileFinding(coords: TileCoords | null): TileFinding {
  return {
    coords,
    hasLoaded: false,
    hasError: false,
    hasNoCoverage: false,
  };
}

function emptyTileStatusSlot(epoch: number): TileStatusSlot {
  return {
    epoch,
    findings: {},
  };
}

export function tileBoundsForCoords(coords: TileCoords): TileViewportBounds {
  const n = 2 ** coords.z;
  const west = (coords.x / n) * 360 - 180;
  const east = ((coords.x + 1) / n) * 360 - 180;
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * coords.y) / n))) * 180) / Math.PI;
  const south = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (coords.y + 1)) / n))) * 180) / Math.PI;
  return { south, west, north, east };
}

function intersectsViewport(a: TileViewportBounds, b: TileViewportBounds): boolean {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;
}

function findingVisibleInViewport(finding: TileFinding, viewport: TileViewportBounds | null): boolean {
  if (!finding.coords || !viewport) {
    return true;
  }
  return intersectsViewport(tileBoundsForCoords(finding.coords), viewport);
}

function resolveFindingStatus(finding: TileFinding): BasemapTileStatus {
  if (finding.hasLoaded) return 'ok';
  if (finding.hasNoCoverage) return 'no-coverage';
  if (finding.hasError) return 'error';
  return 'unknown';
}

// Contract: visitEpoch is monotonically increasing, so epoch ordering is meaningful.
export function selectTileStatusWriteBaseSlot(
  previous: TileStatusSlot | undefined,
  epoch: number,
): TileStatusSlot | null {
  if (!previous) {
    return emptyTileStatusSlot(epoch);
  }

  const previousEpoch = previous.epoch;
  if (!Number.isFinite(previousEpoch)) {
    if (import.meta.env.DEV) {
      console.warn('[MapView] Non-numeric tile-status epoch encountered; resetting slot to current visit epoch.');
    }
    return emptyTileStatusSlot(epoch);
  }

  if (epoch === previousEpoch) {
    return previous;
  }
  if (epoch > previousEpoch) {
    return emptyTileStatusSlot(epoch);
  }
  // For finite numbers, trichotomy holds: exactly one of ===, >, < is true.
  if (epoch < previousEpoch) {
    return null;
  }

  throw new Error('[MapView] Unreachable epoch ordering state');
}

export function resolveTileStatus(
  slot: TileStatusSlot | undefined,
  currentEpoch: number,
  viewport: TileViewportBounds | null,
): BasemapTileStatus {
  if (!slot || slot.epoch !== currentEpoch) {
    return 'unknown';
  }

  let sawOk = false;
  let sawError = false;
  let sawNoCoverage = false;

  for (const finding of Object.values(slot.findings)) {
    if (!findingVisibleInViewport(finding, viewport)) {
      continue;
    }
    const findingStatus = resolveFindingStatus(finding);
    if (findingStatus === 'ok') {
      sawOk = true;
      continue;
    }
    if (findingStatus === 'error') {
      sawError = true;
      continue;
    }
    if (findingStatus === 'no-coverage') {
      sawNoCoverage = true;
    }
  }

  if (sawNoCoverage) return 'no-coverage';
  if (sawError) return 'error';
  if (sawOk) return 'ok';
  return 'unknown';
}

/**
 * Per-visit tile findings for the active basemap, and the Leaflet tile event handlers that write them.
 */
export function useBasemapTileStatus({
  effectiveLayer,
  temporalTileUrl,
  imageryYearSafe,
  viewportBounds,
}: {
  effectiveLayer: MapLayer;
  temporalTileUrl: string | null;
  imageryYearSafe: string | null;
  viewportBounds: TileViewportBounds | null;
}) {
  const [tileStatusByKey, setTileStatusByKey] = useState<Record<string, TileStatusSlot>>({});
  const currentTileContext = useMemo<TileContext>(() => ({
    layer: effectiveLayer,
    temporalTileUrl,
    imageryYearSafe,
  }), [effectiveLayer, temporalTileUrl, imageryYearSafe]);
  const currentTileKey = useMemo(() => tileContextKey(currentTileContext), [currentTileContext]);

  const [visitEpoch, setVisitEpoch] = useState(0);
  const [visitEpochKey, setVisitEpochKey] = useState<string | null>(null);
  // This bump must remain in render phase: in the render where the key changes, handlers can be evaluated with
  // the current key and the pre-bump epoch, but React discards render-pass state-update intermediates so those
  // handlers never commit/attach. Moving the bump to useEffect/callback (or any phase where intermediates can
  // commit) reintroduces the stale-drop regression.
  if (visitEpochKey !== currentTileKey) {
    setVisitEpochKey(currentTileKey);
    setVisitEpoch((n) => n + 1);
  }

  const currentTileStatus = resolveTileStatus(tileStatusByKey[currentTileKey], visitEpoch, viewportBounds);

  const writeTileStatusForKey = useCallback((
    key: string,
    epoch: number,
    coords: TileCoords | null,
    next: (finding: TileFinding) => TileFinding,
  ) => {
    setTileStatusByKey((prev) => {
      const previous = prev[key];
      const slot = selectTileStatusWriteBaseSlot(previous, epoch);
      if (!slot) {
        return prev;
      }

      const findingKey = tileFindingKey(coords);
      const previousFinding = slot.findings[findingKey] ?? emptyTileFinding(coords);

      return {
        ...prev,
        [key]: {
          ...slot,
          findings: {
            ...slot.findings,
            [findingKey]: next(previousFinding),
          },
        },
      };
    });
  }, []);

  const tileEventHandlers = useMemo(() => ({
    tileerror: async (event?: { coords?: TileCoords }) => {
      const captured: TileContext = {
        layer: effectiveLayer,
        temporalTileUrl,
        imageryYearSafe,
      };
      const key = tileContextKey(captured);
      const epoch = visitEpoch;
      const coords = event?.coords ?? null;

      writeTileStatusForKey(key, epoch, coords, (finding) => ({
        ...finding,
        coords,
        hasError: true,
      }));
    },
    tileload: (event?: { coords?: TileCoords }) => {
      const captured: TileContext = {
        layer: effectiveLayer,
        temporalTileUrl,
        imageryYearSafe,
      };
      const key = tileContextKey(captured);
      const epoch = visitEpoch;
      const coords = event?.coords ?? null;
      writeTileStatusForKey(key, epoch, coords, (finding) => ({
        ...finding,
        coords,
        hasLoaded: true,
        hasError: false,
        hasNoCoverage: false,
      }));
    },
  }), [effectiveLayer, temporalTileUrl, imageryYearSafe, visitEpoch, writeTileStatusForKey]);

  return { currentTileStatus, tileEventHandlers };
}
