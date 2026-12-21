// SPDX-License-Identifier: Apache-2.0
//
// A degraded basemap-capabilities answer is never cached as final.
//
// If `/api/basemap/capabilities` fails once while the legacy `/api/maps/loader-config` fallback answers
// `configured:false`, the legacy-derived provider list must not be memoized: otherwise every later map open
// in that page session would show only OpenStreetMap and never refetch. With capabilities failing once and
// then answering, the second call must return the real providers; an implementation that caches the fallback
// returns the stale `google.configured === false`.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getBasemapCapabilities: vi.fn(),
    getMapsLoaderConfig: vi.fn(),
  };
});

import { fetchMapsLoaderConfig, __resetMapsConfigForTest } from './googleMaps';
import { getBasemapCapabilities, getMapsLoaderConfig } from '../api/endpoints';
import type { BasemapCapabilitiesResponse, MapsLoaderConfig } from '../types/results';

const LEGACY: MapsLoaderConfig = {
  configured: false,
  key: null,
  message: 'Google Maps key not configured; OpenStreetMap is the default.',
  satellite: { configured: false, tile_url: null, attribution: null },
};

const CAPABILITIES: BasemapCapabilitiesResponse = {
  providers: [
    { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
    { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true },
    { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true },
  ],
  satellite: { configured: false, tile_url: null, attribution: null },
};

const googleConfigured = (cfg: BasemapCapabilitiesResponse) =>
  cfg.providers.find((p) => p.id === 'google')?.configured;

describe('fetchMapsLoaderConfig — a degraded answer is not final', () => {
  beforeEach(() => {
    __resetMapsConfigForTest();
    vi.clearAllMocks();
  });

  it('refetches after a failed capabilities call (the legacy fallback is not cached as final)', async () => {
    vi.mocked(getBasemapCapabilities)
      .mockRejectedValueOnce(new Error('502 Bad Gateway'))
      .mockResolvedValueOnce(CAPABILITIES);
    vi.mocked(getMapsLoaderConfig).mockResolvedValue(LEGACY);

    // First call: capabilities is down, the legacy fallback answers (google unconfigured) and the answer is
    // marked DEGRADED.
    const first = await fetchMapsLoaderConfig();
    expect(googleConfigured(first)).toBe(false);
    expect(first.degraded).toBe(true);
    expect(getBasemapCapabilities).toHaveBeenCalledTimes(1);

    // Second call: the backend is back; the memo must not have kept the degraded answer.
    const second = await fetchMapsLoaderConfig();
    expect(getBasemapCapabilities).toHaveBeenCalledTimes(2);
    expect(googleConfigured(second)).toBe(true);
    expect(second.degraded).toBeFalsy();
  });

  it('refetches after a capabilities answer that carries no providers', async () => {
    vi.mocked(getBasemapCapabilities)
      .mockResolvedValueOnce({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } })
      .mockResolvedValueOnce(CAPABILITIES);
    vi.mocked(getMapsLoaderConfig).mockResolvedValue(LEGACY);

    const first = await fetchMapsLoaderConfig();
    expect(first.degraded).toBe(true);
    expect(first.providers).toHaveLength(5); // the legacy fallback list, not a final empty world

    const second = await fetchMapsLoaderConfig();
    expect(googleConfigured(second)).toBe(true);
    expect(second.degraded).toBeFalsy();
  });

  it('caches an authoritative answer (one request for repeated calls)', async () => {
    vi.mocked(getBasemapCapabilities).mockResolvedValue(CAPABILITIES);
    vi.mocked(getMapsLoaderConfig).mockResolvedValue(LEGACY);

    const first = await fetchMapsLoaderConfig();
    const second = await fetchMapsLoaderConfig();
    expect(getBasemapCapabilities).toHaveBeenCalledTimes(1);
    expect(googleConfigured(first)).toBe(true);
    expect(googleConfigured(second)).toBe(true);
    expect(second.degraded).toBeFalsy();
  });
});
