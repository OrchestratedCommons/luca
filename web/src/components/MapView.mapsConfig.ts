// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { fetchMapsLoaderConfig } from '../lib/googleMaps';
import {
  normalizeMapsLoaderConfig,
  resolveEffectiveBasemap,
  type NormalizedMapsLoaderConfig,
} from '../lib/basemaps';
import { getMapLayer, getStoredMapLayer, setMapLayer, type MapLayer } from '../lib/prefs';
import { getPrefsChangeVersion, subscribePrefsChange } from '../lib/prefsChange';
import { groupBasemap, type MapGroupId } from '../lib/mapGroups';

// Bounded self-heal for a degraded basemap-capabilities answer. The loader (lib/googleMaps.ts) never caches a
// provider-less answer; these bound how often the open map retries it (MAX_RETRIES attempts, RETRY_MS apart),
// so a recovering backend restores the provider list without closing and reopening the dialog.
const MAPS_CONFIG_MAX_RETRIES = 5;
const MAPS_CONFIG_RETRY_MS = 2000;

/**
 * The basemap capabilities answer, with a bounded retry while it is degraded, and the guards that fall back to
 * OpenStreetMap when the persisted basemap is no longer offered.
 */
export function useMapsConfig({
  surface,
  isOpen,
  group,
}: {
  group?: MapGroupId;
  surface: 'location' | 'overlay';
  isOpen: boolean;
}): { mapsConfig: NormalizedMapsLoaderConfig; layer: MapLayer } {
  const [mapsConfig, setMapsConfig] = useState<NormalizedMapsLoaderConfig>(() =>
    normalizeMapsLoaderConfig({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } }),
  );
  const [loadingConfig, setLoadingConfig] = useState(true);

  // The shown basemap is DERIVED: the group's stored choice, else its default once the config is known (the resolver
  // LocationBoundaryMap uses); an ungrouped (overlay) map shows its stored choice or osm. Recomputed on the prefs-change
  // version, so a user choice (a prefs write) and any other writer's write are followed. Never written.
  const prefsVersion = useSyncExternalStore(subscribePrefsChange, getPrefsChangeVersion, getPrefsChangeVersion);
  const layer = useMemo(
    () => (group ? groupBasemap(group, getStoredMapLayer(group), mapsConfig) : getMapLayer()),
    [group, mapsConfig, prefsVersion],
  );

  // The basemap list must not be frozen at 'only OpenStreetMap'. `fetchMapsLoaderConfig()` does not cache a
  // degraded answer (googleMaps.ts), so this effect refetches on every `isOpen` transition, and while the
  // dialog stays open a degraded answer is retried a bounded number of times with a short backoff. A transient
  // capabilities failure (a slow or 502 backend) heals itself instead of requiring the user to close and reopen
  // the map. Planet stays single-location only: the scope rule lives in the registry, not here.
  // Gated on `isOpen`: the effect is keyed on `[isOpen]`, so it also runs on the close transition, where the
  // dialog renders nothing to hold the answer. A degraded answer fetched on the way out would only schedule
  // retry timers for a surface that is no longer mounted.
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const load = () => {
      fetchMapsLoaderConfig().then((cfg) => {
        if (!active) return;
        const normalized = normalizeMapsLoaderConfig(cfg);
        setMapsConfig(normalized);
        setLoadingConfig(false);
        if (cfg.degraded && attempts < MAPS_CONFIG_MAX_RETRIES) {
          attempts += 1;
          timer = setTimeout(load, MAPS_CONFIG_RETRY_MS);
        }
      });
    };
    load();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [isOpen]);

  useEffect(() => {
    const resolved = resolveEffectiveBasemap(layer, mapsConfig, false, 'single-location');
    if (!loadingConfig && resolved !== layer) {
      // A fallback is written back only over a stored choice; a default was never stored. The derived layer follows.
      if (getStoredMapLayer(group) != null) setMapLayer('osm', group);
    }
  }, [loadingConfig, layer, mapsConfig, isOpen]);

  // The overlay twin of the single-location guard above.
  useEffect(() => {
    if (surface !== 'overlay') return;
    const resolved = resolveEffectiveBasemap(layer, mapsConfig, false, 'all');
    if (!loadingConfig && resolved !== layer) {
      if (getStoredMapLayer(group) != null) setMapLayer('osm', group);
    }
  }, [loadingConfig, layer, mapsConfig, surface]);

  return { mapsConfig, layer };
}
