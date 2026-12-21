// SPDX-License-Identifier: Apache-2.0

import i18n from 'i18next';
import { getBasemapCapabilities, getMapsLoaderConfig } from '../api/endpoints';
import type { BasemapCapabilitiesResponse } from '../types/results';

/** The loader's answer: the capabilities response plus the client-only `degraded` flag. `degraded: true` means
 *  this did NOT come from `/api/basemap/capabilities` (or came back empty) — a lawful default, not the served
 *  truth. It rides the resolved value rather than a module getter so every caller reads the flag of ITS OWN
 *  answer, and a test double that omits it simply reads as authoritative. */
export interface MapsCapabilitiesResult extends BasemapCapabilitiesResponse {
  degraded?: boolean;
}

// In-memory ONLY. Never localStorage/sessionStorage. Lost on reload (re-fetched).
let configPromise: Promise<MapsCapabilitiesResult> | null = null;

const EMPTY_CAPABILITIES: BasemapCapabilitiesResponse = {
  providers: [],
  satellite: { configured: false, tile_url: null, attribution: null },
};

/** An answer that actually carries providers is AUTHORITATIVE; anything else is DEGRADED. */
function hasProviders(cfg: BasemapCapabilitiesResponse | null | undefined): boolean {
  return !!cfg && Array.isArray(cfg.providers) && cfg.providers.length > 0;
}

/** The legacy `/api/maps/loader-config` shape, expanded to the provider list `/capabilities` would carry. */
function legacyProviders(legacy: { configured?: boolean; satellite?: BasemapCapabilitiesResponse['satellite'] }): BasemapCapabilitiesResponse {
  return {
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      { id: 'satellite', label: i18n.t('map:selector.satellite'), auth: 'key', temporal: false, scope: 'all', configured: !!legacy.satellite?.configured },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: !!legacy.configured },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: !!legacy.configured },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: false },
    ],
    satellite: legacy.satellite ?? { configured: false, tile_url: null, attribution: null },
  } as BasemapCapabilitiesResponse;
}

/**
 * Fetch basemap capabilities, memoized in-memory for as long as the answer is AUTHORITATIVE.
 *
 * A degraded answer is never cached as final.
 * `/api/basemap/capabilities` is the ONLY source that knows a basemap key is configured on a deployment
 * whose keys live in the encrypted store. The legacy `/api/maps/loader-config` fallback answers
 * `configured:false` on exactly those deployments. So if capabilities failed once (e.g. a slow or 502 backend)
 * and the cheap legacy fallback answered instead, memoizing the legacy-derived provider list forever would give
 * every later map open in that page session `providers` with google unconfigured, showing ONLY OpenStreetMap,
 * even after the backend recovered.
 *
 * A degraded answer is still RETURNED — the map must draw, and OpenStreetMap is a lawful default — but the
 * memo is dropped, so the next caller refetches. MapView refetches on the dialog opening and retries a
 * bounded number of times while it stays open (MapView.tsx), so the list self-heals when the backend returns.
 */
export function fetchMapsLoaderConfig(): Promise<MapsCapabilitiesResult> {
  if (configPromise) return configPromise;
  configPromise = getBasemapCapabilities()
    // An answer that carries no providers is DEGRADED too, not a final empty world.
    .then((cfg) => (hasProviders(cfg) ? cfg : null))
    .catch(() => null)
    .then(async (authoritative) => {
      if (authoritative) return authoritative;
      let degraded: MapsCapabilitiesResult;
      try {
        degraded = legacyProviders(await getMapsLoaderConfig());
      } catch {
        degraded = EMPTY_CAPABILITIES;
      }
      // Drop the memo LAST, so a caller arriving during the fallback fetch joins THIS attempt rather than
      // starting a second one, and only after the degraded answer exists does the next call refetch.
      configPromise = null;
      return { ...degraded, degraded: true };
    });
  return configPromise;
}

/** Test-only reset for the memoized in-memory config. */
export function __resetMapsConfigForTest(): void {
  configPromise = null;
}

// Compatibility no-op; Google JS SDK path is retired.
export function loadGoogleMapsScript(_key: string): Promise<void> {
  return Promise.resolve();
}

/** Test-only reset hook retained for compatibility. */
export function __resetGoogleLoaderForTest(): void {}
