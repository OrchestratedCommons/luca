// SPDX-License-Identifier: Apache-2.0

import { stripComments } from '../test/sourceCensus';
import { existsSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

import ymEntryForms from '../test/fixtures/ymEntryForms.generated.json';

import {
  appendYm,
  clampYearToBounds,
  clampYmToRange,
  DEFAULT_OVER_ZOOM_LEVELS,
  getAvailableBasemapOptions,
  getMapMaxOverZoom,
  getMapMaxZoom,
  getProviderTemporal,
  getSelectedStreamedBasemap,
  indexToYm,
  isYm,
  normalizeMapsLoaderConfig,
  normalizeTemporalBounds,
  parseYmEntry,
  PROVIDER_OVER_ZOOM_LEVELS,
  PROVIDER_REGISTRY,
  resolveEffectiveBasemap,
  resolveRenderBasemap,
  templateWithDates,
  templateWithYm,
  ymIndex,
  ymSpan,
} from './basemaps';

describe('basemaps helpers', () => {
  it('excludes satellite when unconfigured and falls back to osm', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: false },
        { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: false },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const ids = getAvailableBasemapOptions(cfg).map((x) => x.id);
    expect(ids).toEqual(['osm']);
    expect(getSelectedStreamedBasemap('satellite', cfg).id).toBe('osm');
    expect(resolveEffectiveBasemap('satellite', cfg, false)).toBe('osm');
  });

  it('uses same-origin provider tile templates and enables planet only in single-location scope', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: true },
        { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true },
        { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true },
      ],
      satellite: { configured: true, tile_url: null, attribution: '© Example' },
    });

    const allIds = getAvailableBasemapOptions(cfg, 'all').map((x) => x.id);
    expect(allIds).toEqual(['osm', 'satellite', 'google', 'google-satellite']);

    const singleLocationIds = getAvailableBasemapOptions(cfg, 'single-location').map((x) => x.id);
    expect(singleLocationIds).toEqual(['osm', 'satellite', 'google', 'google-satellite', 'planet']);

    const sat = getSelectedStreamedBasemap('satellite', cfg);
    expect(sat.url).toBe('/api/basemap/satellite/tiles/{z}/{x}/{y}');

    const googleRoad = getSelectedStreamedBasemap('google', cfg);
    expect(googleRoad.url).toBe('/api/basemap/google/tiles/{z}/{x}/{y}?map_type=roadmap');

    const googleSat = getSelectedStreamedBasemap('google-satellite', cfg);
    expect(googleSat.url).toBe('/api/basemap/google/tiles/{z}/{x}/{y}?map_type=satellite');

    expect(resolveEffectiveBasemap('planet', cfg, false, 'single-location')).toBe('planet');
    expect(resolveEffectiveBasemap('planet', cfg, false, 'all')).toBe('osm');
  });

  it('keeps planet out of options when unconfigured', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: false },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getAvailableBasemapOptions(cfg, 'single-location').map((x) => x.id)).toEqual(['osm']);
    expect(getAvailableBasemapOptions(cfg, 'all').map((x) => x.id)).toEqual(['osm']);
  });

  it('returns typed provider-temporal contract', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: false },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getProviderTemporal('planet', cfg)).toEqual({
      id: 'planet',
      tileTemplate: '/api/basemap/planet/tiles/{z}/{x}/{y}?ym={ym}',
      attribution: '© Planet',
      temporal: true,
      temporalRange: null,
      temporalGranularity: 'month',
      temporalValues: null,
      maxNativeZoom: 15, // cfg omits per-provider max → single generic DEFAULT_MAX_NATIVE_ZOOM
    });

    expect(getProviderTemporal('osm', cfg)).toEqual({
      id: 'osm',
      tileTemplate: '/api/basemap/osm/tiles/{z}/{x}/{y}',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      temporal: false,
      temporalRange: null,
      temporalGranularity: 'month',
      temporalValues: null,
      maxNativeZoom: 15, // cfg omits per-provider max → single generic DEFAULT_MAX_NATIVE_ZOOM
    });
  });

  it('propagates disabled_reason into dropdown options', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, disabled_reason: 'budget' },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const planet = getAvailableBasemapOptions(cfg, 'single-location').find((x) => x.id === 'planet');
    expect(planet?.disabledReason).toBe('budget');
  });

  it('clamps stale ym before URL derivation', () => {
    const bounds = normalizeTemporalBounds({ min: '2023-01', max: '2023-03' }, '2016-01', new Date('2024-07-01T00:00:00Z'));
    const clamped = clampYmToRange('2022-12', bounds);
    expect(clamped).toBe('2023-01');
    expect(appendYm('https://tiles.example/proxy', clamped!)).toBe('https://tiles.example/proxy?ym=2023-01');
  });

  it('builds planet temporal URL with one resolved ym', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: false },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const provider = getProviderTemporal('planet', cfg);
    const ym = '2026-05';
    const temporalUrl = templateWithYm(provider.tileTemplate, ym);

    expect(temporalUrl).toBe(`/api/basemap/planet/tiles/{z}/{x}/{y}?ym=${encodeURIComponent(ym)}`);
    expect(temporalUrl).not.toContain('{ym}');
    expect(temporalUrl).not.toContain('&ym=');
  });

  it('leaves google template unchanged when no {ym} placeholder exists', () => {
    const tpl = '/api/basemap/google/tiles/{z}/{x}/{y}?map_type=satellite';
    expect(templateWithYm(tpl, '2026-04')).toBe(tpl);
  });

  it('normalizes null/absent temporal_granularity to month at getProviderTemporal', () => {
    const withNull = normalizeMapsLoaderConfig({
      providers: [
        {
          id: 'planet',
          label: 'Planet',
          auth: 'key+user',
          temporal: true,
          scope: 'single-location',
          configured: true,
          temporal_granularity: null,
        },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    const withAbsent = normalizeMapsLoaderConfig({
      providers: [
        {
          id: 'planet',
          label: 'Planet',
          auth: 'key+user',
          temporal: true,
          scope: 'single-location',
          configured: true,
        },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getProviderTemporal('planet', withNull).temporalGranularity).toBe('month');
    expect(getProviderTemporal('planet', withAbsent).temporalGranularity).toBe('month');
  });

  it('clampYearToBounds accepts listed years and rejects non-members without snapping', () => {
    const years = ['2017', '2018', '2020'];
    expect(clampYearToBounds('2020', years)).toBe('2020');
    expect(clampYearToBounds('2019', years)).toBeNull();
    expect(clampYearToBounds('2020-01', years)).toBeNull();
  });

  it('resolves requested ids to distinct effective backdrops based on provider configuration', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: false },
        { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true },
        { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true },
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const requested = ['osm', 'satellite', 'google', 'google-satellite', 'planet'] as const;
    const effectiveAll = requested.map((id) => resolveEffectiveBasemap(id, cfg, false, 'all'));
    expect(effectiveAll).toEqual(['osm', 'osm', 'google', 'google-satellite', 'osm']);
    expect(new Set(effectiveAll)).toEqual(new Set(['osm', 'google', 'google-satellite']));

    const effectiveSingle = requested.map((id) => resolveEffectiveBasemap(id, cfg, false, 'single-location'));
    expect(new Set(effectiveSingle)).toEqual(new Set(['osm', 'google', 'google-satellite', 'planet']));
  });
});

describe('CDSE provider', () => {
  it('is listed in the registry and available when configured', () => {
    expect(PROVIDER_REGISTRY.some((p) => p.id === 'cdse')).toBe(true);
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'cdse', label: 'Sentinel-2 (Copernicus Data Space)', auth: 'key', temporal: true, scope: 'all', configured: true, temporal_granularity: 'day', max_native_zoom: 14 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    expect(getAvailableBasemapOptions(cfg, 'all').map((x) => x.id)).toContain('cdse');
    const resolved = resolveRenderBasemap('cdse', cfg, 'all');
    expect(resolved.id).toBe('cdse');
    expect(resolved.temporalGranularity).toBe('day');
    expect(resolved.maxNativeZoom).toBe(14);
  });

  it('attribution is SINGLE-SOURCED from the server, not a frontend literal', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'cdse', label: 'Sentinel-2', auth: 'key', temporal: true, scope: 'all', configured: true, attribution: 'Contains modified Copernicus Sentinel data [Year]' },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    const provider = getProviderTemporal('cdse', cfg);
    // The attribution TEXT comes wholly from the server; the server's `[Year]` PLACEHOLDER is
    // substituted with the imagery year, because only the client knows which period the user
    // picked. The template is the server's, the year is the client's. Rendering the bracket
    // verbatim would show an attribution that omits the one fact it exists to carry: which
    // year's data this is.
    expect(provider.attribution).toContain('Contains modified Copernicus Sentinel data');
    // The placeholder must never survive to a screen.
    expect(provider.attribution).not.toContain('[Year]');
    // getProviderTemporal has no period in hand, so it falls back to the current year.
    expect(provider.attribution).toBe(
      `Contains modified Copernicus Sentinel data ${new Date().getUTCFullYear()}`,
    );
    // The registry holds NO hardcoded Copernicus literal. A literal here would pass the bug:
    // the frontend would render the right words while single-sourcing nothing. The substitution
    // helper only ever handles the `[Year]` token, so it adds no provider text of its own.
    // The census reads code, not comments: a comment in `basemaps.ts` explaining the `[Year]`
    // substitution must not trip this assertion, since explaining a guard has to name the thing
    // the guard forbids.
    const src = stripComments(require('node:fs').readFileSync(`${__dirname}/basemaps.ts`, 'utf8'));
    expect(src).not.toMatch(/Copernicus\s+Sentinel\s+data/);
    // Control: stripping comments must not have blinded the census to a REAL literal. If this
    // ever fails to match, the guard above proves nothing.
    expect(stripComments("const a = 'Contains modified Copernicus Sentinel data';")).toMatch(
      /Copernicus\s+Sentinel\s+data/,
    );
    // ...and a literal hiding in a comment is still correctly IGNORED.
    expect(stripComments('// Contains modified Copernicus Sentinel data')).not.toMatch(
      /Copernicus\s+Sentinel\s+data/,
    );
  });

  it('templateWithDates substitutes {dates} in the CDSE wire template (§2.5)', () => {
    const tpl = '/api/basemap/cdse/tiles/{z}/{x}/{y}?dates={dates}';
    expect(templateWithDates(tpl, '2025-01-15/2025-01-20')).toBe(
      '/api/basemap/cdse/tiles/{z}/{x}/{y}?dates=2025-01-15%2F2025-01-20',
    );
    // A day-granularity render substitutes the closed range.
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'cdse', label: 'Sentinel-2', auth: 'key', temporal: true, scope: 'all', configured: true, temporal_granularity: 'day' },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    const resolved = resolveRenderBasemap('cdse', cfg, 'all', undefined, undefined, '2025-01-15/2025-01-20');
    expect(resolved.url).toBe('/api/basemap/cdse/tiles/{z}/{x}/{y}?dates=2025-01-15%2F2025-01-20');
  });

  it('CDSE falls back to OSM when unconfigured', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [{ id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true }],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    expect(resolveEffectiveBasemap('cdse', cfg, false, 'all')).toBe('osm');
  });
});

describe('resolveRenderBasemap (single-resolution join)', () => {
  const cfg = normalizeMapsLoaderConfig({
    providers: [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
      { id: 'satellite', label: 'Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 17 },
      { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'google-satellite', label: 'Google Satellite', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
    ],
    satellite: { configured: true, tile_url: null, attribution: '© Example' },
  });

  it('returns the effective id, urls for BOTH google ids with distinct map_type', () => {
    const road = resolveRenderBasemap('google', cfg);
    expect(road.id).toBe('google');
    expect(road.url).toBe('/api/basemap/google/tiles/{z}/{x}/{y}?map_type=roadmap');

    const sat = resolveRenderBasemap('google-satellite', cfg);
    expect(sat.id).toBe('google-satellite');
    expect(sat.url).toBe('/api/basemap/google/tiles/{z}/{x}/{y}?map_type=satellite');

    // same attribution + same maxNativeZoom (the asymmetry is real and
    // expected) but the URLs differ — identity is carried by `id`, which the
    // surfaces use as the layer key.
    expect(sat.attribution).toBe(road.attribution);
    expect(sat.maxNativeZoom).toBe(road.maxNativeZoom);
    expect(sat.url).not.toBe(road.url);
  });

  it('substitutes OSM and reports OSM when the requested provider is unavailable', () => {
    const unavail = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
        { id: 'google', label: 'Google Maps', auth: 'key', temporal: false, scope: 'all', configured: false },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });
    const r = resolveRenderBasemap('google-satellite', unavail);
    expect(r.id).toBe('osm');
    expect(r.url).toBe('/api/basemap/osm/tiles/{z}/{x}/{y}');
    expect(r.temporal).toBe(false);
  });

  it('substitutes {ym} on the temporal path and marks temporal=true', () => {
    const r = resolveRenderBasemap('planet', cfg, 'single-location', '2026-05');
    expect(r.id).toBe('planet');
    expect(r.temporal).toBe(true);
    expect(r.url).toBe(`/api/basemap/planet/tiles/{z}/{x}/{y}?ym=${encodeURIComponent('2026-05')}`);
    expect(r.url).not.toContain('{ym}');
  });

  it('keeps planet out of the all-scope surface (scope contract)', () => {
    const r = resolveRenderBasemap('planet', cfg, 'all');
    expect(r.id).toBe('osm');
  });

  it('sources maxNativeZoom from the capability, not a hardcoded const', () => {
    const r = resolveRenderBasemap('google', cfg, 'all');
    expect(r.maxNativeZoom).toBe(22);
  });
});

describe('getMapMaxOverZoom', () => {
  it('A: ceiling exceeds max_native_zoom by provider K (google)', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getMapMaxOverZoom(cfg)).toBe(22 + PROVIDER_OVER_ZOOM_LEVELS.google);
    expect(getMapMaxOverZoom(cfg)).toBeGreaterThan(getMapMaxZoom(cfg));
  });

  it('B: non-default provider K drives the ceiling (planet)', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'planet', label: 'Planet', auth: 'key+user', temporal: true, scope: 'single-location', configured: true, max_native_zoom: 18 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(PROVIDER_OVER_ZOOM_LEVELS.planet).not.toBe(PROVIDER_OVER_ZOOM_LEVELS.osm);
    expect(getMapMaxOverZoom(cfg)).toBe(18 + PROVIDER_OVER_ZOOM_LEVELS.planet);
    expect(getMapMaxOverZoom(cfg) - getMapMaxZoom(cfg)).toBe(PROVIDER_OVER_ZOOM_LEVELS.planet);
  });

  it('C: takes max(native + K) across providers', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true, max_native_zoom: 19 },
        { id: 'google', label: 'Google', auth: 'key', temporal: false, scope: 'all', configured: true, max_native_zoom: 22 },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    const expected = Math.max(
      19 + PROVIDER_OVER_ZOOM_LEVELS.osm,
      22 + PROVIDER_OVER_ZOOM_LEVELS.google,
    );
    expect(getMapMaxOverZoom(cfg)).toBe(expected);
  });

  it('D: empty providers falls back to DEFAULT_MAX_NATIVE_ZOOM + default K', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(Number.isFinite(getMapMaxOverZoom(cfg))).toBe(true);
    expect(getMapMaxOverZoom(cfg)).toBe(15 + DEFAULT_OVER_ZOOM_LEVELS);
  });

  it('E: missing max_native_zoom uses DEFAULT_MAX_NATIVE_ZOOM and stays finite', () => {
    const cfg = normalizeMapsLoaderConfig({
      providers: [
        { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      ],
      satellite: { configured: false, tile_url: null, attribution: null },
    });

    expect(getMapMaxOverZoom(cfg)).toBe(15 + PROVIDER_OVER_ZOOM_LEVELS.osm);
    expect(Number.isFinite(getMapMaxOverZoom(cfg))).toBe(true);
  });
});

describe('temporal month-index helpers', () => {
  const bounds = { min: '2016-01', max: '2026-08' };
  const forms = (ymEntryForms as { forms: Array<{ id: string; input: string; expected: string | null }> }).forms;

  it('ymIndex values are stable and monotonic', () => {
    expect(ymIndex('2016-01')).toBe(24192);
    expect(ymIndex('2020-06')).toBe(24245);
    expect(ymIndex('2026-08')).toBe(24319);
  });

  it('ymSpan handles normal and degenerate bounds', () => {
    expect(ymSpan(bounds)).toBe(127);
    expect(ymSpan({ min: '2020-05', max: '2020-05' })).toBe(0);
  });

  it('indexToYm projects key points in the range', () => {
    expect(indexToYm(0, bounds)).toBe('2016-01');
    expect(indexToYm(53, bounds)).toBe('2020-06');
    expect(indexToYm(127, bounds)).toBe('2026-08');
  });

  it('indexToYm/ymIndex round-trip every index in-domain', () => {
    for (let i = 0; i <= ymSpan(bounds); i += 1) {
      const ym = indexToYm(i, bounds);
      expect(isYm(ym)).toBe(true);
      expect(ymIndex(ym) - ymIndex(bounds.min)).toBe(i);
    }
  });

  it('parseYmEntry follows the imported generated form list (all 33 rows)', () => {
    expect(forms).toHaveLength(33);
    for (const form of forms) {
      expect(parseYmEntry(form.input)).toBe(form.expected);
    }
  });

  it('dataset shape invariants hold (ids, expected split, duplicate-input policy, F18 present)', () => {
    const ids = forms.map((f) => f.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(forms.length);

    const accepted = forms.filter((f) => f.expected !== null);
    const rejected = forms.filter((f) => f.expected === null);
    // The grammar accepts and normalises dot/slash/space separators to YYYY-MM,
    // so 6 forms are accepted; the rejected set is 27 rows from 26 distinct inputs.
    expect(accepted).toHaveLength(6);
    expect(rejected).toHaveLength(27);

    const rejectedDistinctInputs = new Set(rejected.map((f) => f.input));
    expect(rejectedDistinctInputs.size).toBe(26);

    const duplicateInputs = forms
      .map((f) => f.input)
      .filter((input, idx, all) => all.indexOf(input) !== idx);
    expect(Array.from(new Set(duplicateInputs))).toEqual(['2025']);

    expect(forms.some((f) => f.input === '' && f.id === 'F18')).toBe(true);

    // Every accepted form normalises to a strict YYYY-MM (a separator form
    // like '2020.06' legitimately normalises to '2020-06', ≠ its raw input).
    for (const form of forms) {
      expect(form.expected === null || isYm(form.expected || '')).toBe(true);
    }
  });

  it('the generated fixture ships with the source', () => {
    expect(existsSync(`${process.cwd()}/src/test/fixtures/ymEntryForms.generated.json`)).toBe(true);
  });
});
