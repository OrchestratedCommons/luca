// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Map polish: status overlays, rewords, config-driven zoom, display-only copy.
// vitest runs with css:false, so CSS placement is asserted via source content-match.
describe('register map-polish (status-move + rewords + config-driven zoom)', () => {
  // A — bottom-left placement (CSS content-match; jsdom cannot compute layout)
  it('A: status overlays render bottom-left (not top-center)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/MapView.css'), 'utf8');
    const rule = css.match(/\.map-grid-status,[\s\S]*?\}/)?.[0] ?? '';
    expect(rule).toMatch(/bottom:/);
    expect(rule).toMatch(/left:\s*0\.5rem/);
    expect(rule).not.toMatch(/top:\s*0\.5rem/);
    expect(rule).not.toMatch(/transform:\s*translateX\(-50%\)/);
  });

  it('A: basemap-tile-error stacks upward via bottom offset', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/MapView.css'), 'utf8');
    const rule = css.match(/\.basemap-tile-error\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(rule).toMatch(/bottom:/);
    expect(rule).not.toMatch(/top:/);
  });

  // C (frontend) - config-driven derivation + wiring
  it('C: getMapMaxZoom derives the UI ceiling FROM capabilities data (config-driven, not hardcoded)', async () => {
    const { getMapMaxZoom, getProviderTemporal, normalizeMapsLoaderConfig } = await import('../../lib/basemaps');
    // Build a capabilities-shaped cfg carrying per-provider max_native_zoom (the single source)
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
        { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    expect(getMapMaxZoom(cfg)).toBe(22); // = max over capabilities, google
    expect(getProviderTemporal('planet', cfg).maxNativeZoom).toBe(18); // per-provider, from cfg
    expect(getProviderTemporal('osm', cfg).maxNativeZoom).toBe(19);
    // Prove it tracks config, not a constant: a different cfg yields a different ceiling
    const cfg2 = normalizeMapsLoaderConfig({
      providers: [{ id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 17 }],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    expect(getMapMaxZoom(cfg2)).toBe(17); // not pinned to 22: config-driven
  });

  it('C: basemaps.ts has NO hardcoded per-provider maxNativeZoom constant (anti-hardcode guard)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/basemaps.ts'), 'utf-8');
    // Neither the camelCase contract field nor the snake_case capability field may carry a
    // numeric literal on a provider object: `max_native_zoom: 19` literals in the legacy branch
    // would slip past a camelCase-only guard. Guard both forms.
    expect(src).not.toMatch(/maxNativeZoom:\s*\d+/); // no `maxNativeZoom: 22` etc. on consts
    expect(src).not.toMatch(/max_native_zoom:\s*\d+/); // no `max_native_zoom: 19` in the legacy literals
    expect(src).not.toContain('export const MAP_MAX_ZOOM'); // no static ceiling const
    expect(src).toContain('export function getMapMaxZoom'); // derived from cfg instead
    expect(src).toContain('DEFAULT_MAX_NATIVE_ZOOM'); // the single generic fallback exists
  });

  it('C: MapView wires config-driven maxNativeZoom + maxZoom (source guard)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapView.tsx'), 'utf-8');
    expect(src).toContain('maxNativeZoom={resolved.maxNativeZoom}');
    expect(src).toContain('maxZoom={getMapMaxOverZoom(mapsConfig)}');
  });

  it('C: OverlayMapView wires config-driven maxNativeZoom + maxZoom (source guard)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/OverlayMapView.tsx'), 'utf-8');
    expect(src).toContain('maxNativeZoom');
    expect(src).toContain('maxZoom={mapMaxZoom}'); // prop fed by getMapMaxZoom(mapsConfig)
    expect(src).toContain('getMapMaxOverZoom');
  });

  // D — display-only copy (source guard)
  it('D: downsample copy is routed via i18n key and states the presence aggregate without claiming analysis is unaffected in en catalog', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapLayers.tsx'), 'utf-8');
    const enMap = JSON.parse(readFileSync(resolve(process.cwd(), 'src/locales/en/map.json'), 'utf-8')) as any;
    expect(src).toContain("t('surface.downsampled')");
    expect(enMap.surface.downsampled).toContain('presence of any pixel');
    expect(enMap.surface.downsampled).not.toContain('analysis unaffected');
    expect(enMap.surface.downsampled).not.toContain('memory budget');
  });
});
