// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OVER_ZOOM_LEVELS,
  getAvailableBasemapOptions,
  getSelectedStreamedBasemap,
  normalizeMapsLoaderConfig,
  PROVIDER_OVER_ZOOM_LEVELS,
  PROVIDER_REGISTRY,
} from './basemaps';

const cfg = (configured: boolean) =>
  normalizeMapsLoaderConfig({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      { id: 'light', label: 'Light', auth: 'key', temporal: false, scope: 'all', configured, attribution: '© OSM, CARTO' },
    ],
    satellite: { configured: false, tile_url: null, attribution: null },
  } as never);

describe('light basemap', () => {
  it('has a registry row with the proxy template', () => {
    const row = PROVIDER_REGISTRY.find((p) => p.id === 'light');
    expect(row?.tileTemplate).toBe('/api/basemap/light/tiles/{z}/{x}/{y}');
    expect(row?.auth).toBe('key');
  });
  it('is available only when configured', () => {
    expect(getAvailableBasemapOptions(cfg(false)).map((o) => o.id)).toEqual(['osm']);
    expect(getAvailableBasemapOptions(cfg(true)).map((o) => o.id)).toEqual(['osm', 'light']);
  });
  it('takes its attribution from the capability and falls back to osm when unconfigured', () => {
    expect(getSelectedStreamedBasemap('light', cfg(true)).attribution).toBe('© OSM, CARTO');
    expect(getSelectedStreamedBasemap('light', cfg(false)).id).toBe('osm');
  });
  it('has an over-zoom level', () => {
    expect(PROVIDER_OVER_ZOOM_LEVELS.light).toBe(DEFAULT_OVER_ZOOM_LEVELS);
  });
});
