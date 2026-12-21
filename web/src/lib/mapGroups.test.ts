// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { buildLayerRegistry } from './layerRegistry';
import { normalizeMapsLoaderConfig } from './basemaps';
import { DEFAULT_MAP_GROUP, filterServedLayers, groupBasemap, groupGridIds, groupRegistry, MAP_GROUP_PROFILES } from './mapGroups';

vi.mock('./googleMaps', () => ({}));

const cfg = (light: boolean) => normalizeMapsLoaderConfig({
  providers: [
    { id: 'osm', label: 'OSM', auth: 'keyless', temporal: false, scope: 'all', configured: true },
    { id: 'light', label: 'Light', auth: 'key', temporal: false, scope: 'all', configured: light },
  ],
  satellite: { configured: false, tile_url: null, attribution: null },
} as any);

describe('MAP_GROUP_PROFILES', () => {
  it('is the table', () => {
    expect(DEFAULT_MAP_GROUP).toBe('post2020_alerts');
    expect(MAP_GROUP_PROFILES).toEqual({
      post2020_alerts: { registry: {}, omitLayers: [], defaultVisible: {}, basemapPreference: ['osm'], prefsSuffix: '', labelKey: 'groups.post2020Alerts', fileTag: 'post-alerts', summarySizing: 'share' },
      ef: {
        registry: { ef: true },
        omitLayers: ['pixel-jrc', 'pixel-sbtn', 'pixel-tcl', 'pixel-alerts'],
        defaultVisible: { 'pixel-eftcl': true },
        basemapPreference: ['osm'],
        prefsSuffix: '.ef',
        labelKey: 'groups.ef',
        fileTag: 'ef',
        summarySizing: 'share',
      },
    });
  });
});

describe('groupRegistry', () => {
  it('ef has its look-back layer and no other grid layer', () => {
    expect(groupRegistry('ef', 'production').map((l) => l.id)).toEqual(['pixel-eftcl', 'parcels', 'selection']);
  });
  it('post2020_alerts is the base registry exactly', () => {
    expect(groupRegistry('post2020_alerts', 'production')).toEqual(buildLayerRegistry('production'));
  });
  it('groupGridIds and the served-layer filter follow the registry', () => {
    expect(groupGridIds('ef')).toEqual(['eftcl']);
    expect(groupGridIds('post2020_alerts')).toEqual(['jrc', 'sbtn', 'alerts', 'tcl']);
    const served = [{ id: 'jrc' }, { id: 'sbtn' }, { id: 'tcl' }, { id: 'eftcl' }];
    expect(filterServedLayers('ef', served)).toEqual([{ id: 'eftcl' }]);
    expect(filterServedLayers('post2020_alerts', served)).toEqual(served.filter((l) => l.id !== 'eftcl'));
    expect(filterServedLayers('ef', undefined)).toBeUndefined();
  });
});

describe('groupBasemap', () => {
  it('stored wins', () => expect(groupBasemap('ef', 'osm', cfg(true))).toBe('osm'));
  it('ef with light configured and no stored value is still osm', () => expect(groupBasemap('ef', null, cfg(true))).toBe('osm'));
  it('ef with light unavailable falls to osm', () => expect(groupBasemap('ef', null, cfg(false))).toBe('osm'));
  it('post2020_alerts defaults to osm', () => expect(groupBasemap('post2020_alerts', null, cfg(true))).toBe('osm'));
});
