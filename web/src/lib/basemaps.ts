// SPDX-License-Identifier: Apache-2.0

import i18n from 'i18next';
import type {
  BasemapCapabilitiesResponse,
  BasemapProviderCapability,
  MapsLoaderConfig,
  SatelliteLoaderConfig,
} from '../types/results';

export type BasemapId = 'osm' | 'satellite' | 'google' | 'google-satellite' | 'planet' | 'cdse' | 'light';
export type BasemapAuth = 'keyless' | 'key' | 'key+user';
export type BasemapScope = 'all' | 'single-location';

export interface StreamedBasemap {
  id: BasemapId;
  label: string;
  url: string;
  attribution: string;
}

export interface TemporalRange {
  min: string; // YYYY-MM
  max: string; // YYYY-MM
}

export interface TemporalDateRange {
  min: string; // YYYY-MM-DD
  max: string; // YYYY-MM-DD
}

export interface ProviderTemporalContract {
  id: BasemapId;
  tileTemplate: string;
  attribution: string;
  temporal: boolean;
  temporalRange: TemporalRange | null;
  temporalGranularity: TemporalGranularity;
  temporalValues: string[] | null;
  maxNativeZoom: number;   // sourced from cfg.providers, NOT a hardcoded const
}

// SINGLE generic offline/legacy fallback (matches backend basemap_max_zoom global). NOT a
// per-provider hardcode — real per-provider maxima ride the /capabilities contract.
const DEFAULT_MAX_NATIVE_ZOOM = 15;

// Over-zoom depth K (zoom levels allowed past each provider's native tile cap).
// K is frontend UI config (not backend capabilities). Invariant: values are non-negative integers.
// Exported for direct test assertions (config over hardcoding).
export const DEFAULT_OVER_ZOOM_LEVELS = 3;

// Per-provider over-zoom levels. Leaflet has one map-wide maxZoom, so the effective ceiling
// is max(native + K) across providers. planet intentionally differs to exercise per-provider tuning.
export const PROVIDER_OVER_ZOOM_LEVELS: Record<BasemapId, number> = {
  osm: DEFAULT_OVER_ZOOM_LEVELS,
  satellite: DEFAULT_OVER_ZOOM_LEVELS,
  google: DEFAULT_OVER_ZOOM_LEVELS,
  'google-satellite': DEFAULT_OVER_ZOOM_LEVELS,
  planet: 4,
  cdse: DEFAULT_OVER_ZOOM_LEVELS,
  light: DEFAULT_OVER_ZOOM_LEVELS,
};

export interface NormalizedMapsLoaderConfig {
  providers: BasemapProviderCapability[];
  satellite: SatelliteLoaderConfig;
  basemapImageryFloorYm?: string;
}

// The OpenStreetMap credit, in the language in use (map:attribution.osm keeps the copyright link).
const osmAttribution = (): string => i18n.t('map:attribution.osm', { url: 'https://www.openstreetmap.org/copyright' });

export interface BasemapProvider {
  id: BasemapId;
  label: string;
  auth: BasemapAuth;
  temporal: boolean;
  scope: BasemapScope;
  tileTemplate: string;
  attribution: (cfg: NormalizedMapsLoaderConfig) => string;
  available: (cfg: NormalizedMapsLoaderConfig, scope: BasemapScope) => boolean;
}

function providerConfigured(cfg: NormalizedMapsLoaderConfig, id: string): boolean {
  return cfg.providers.some((p) => p.id === id && p.configured);
}

const OSM_PROVIDER: BasemapProvider = {
  id: 'osm',
  label: 'OpenStreetMap',
  auth: 'keyless',
  temporal: false,
  scope: 'all',
  tileTemplate: '/api/basemap/osm/tiles/{z}/{x}/{y}',
  attribution: () => osmAttribution(),
  available: () => true,
};

const SATELLITE_PROVIDER: BasemapProvider = {
  id: 'satellite',
  // A generic word, not a product name: read from the catalog in the language in use.
  get label() {
    return i18n.t('map:selector.satellite');
  },
  auth: 'key',
  temporal: false,
  scope: 'all',
  tileTemplate: '/api/basemap/satellite/tiles/{z}/{x}/{y}',
  attribution: (cfg) => cfg.satellite.attribution ?? '',
  available: (cfg) => cfg.satellite.configured,
};

// Light-grey basemap (CARTO Positron class). Attribution is single-sourced from the server capability.
const LIGHT_PROVIDER: BasemapProvider = {
  id: 'light',
  get label() {
    return i18n.t('map:selector.light');
  },
  auth: 'key',
  temporal: false,
  scope: 'all',
  tileTemplate: '/api/basemap/light/tiles/{z}/{x}/{y}',
  attribution: (cfg) => cfg.providers.find((p) => p.id === 'light')?.attribution ?? '',
  available: (cfg) => providerConfigured(cfg, 'light'),
};

const GOOGLE_PROVIDER: BasemapProvider = {
  id: 'google',
  label: 'Google Maps',
  auth: 'key',
  temporal: false,
  scope: 'all',
  tileTemplate: '/api/basemap/google/tiles/{z}/{x}/{y}?map_type=roadmap',
  attribution: () => '© Google',
  available: (cfg) => providerConfigured(cfg, 'google'),
};

const GOOGLE_SATELLITE_PROVIDER: BasemapProvider = {
  id: 'google-satellite',
  label: 'Google Satellite',
  auth: 'key',
  temporal: false,
  scope: 'all',
  tileTemplate: '/api/basemap/google/tiles/{z}/{x}/{y}?map_type=satellite',
  attribution: () => '© Google',
  available: (cfg) => providerConfigured(cfg, 'google'),
};

const PLANET_PROVIDER: BasemapProvider = {
  id: 'planet',
  label: 'Planet',
  auth: 'key+user',
  temporal: true,
  scope: 'single-location',
  tileTemplate: '/api/basemap/planet/tiles/{z}/{x}/{y}?ym={ym}',
  attribution: () => '© Planet',
  available: (cfg, scope) => providerConfigured(cfg, 'planet') && scope === 'single-location',
};

const CDSE_PROVIDER: BasemapProvider = {
  id: 'cdse',
  label: 'Sentinel-2 (Copernicus Data Space)',
  auth: 'key',
  temporal: true,
  scope: 'all',
  // `{dates}` is the CDSE wire parameter — substituted by the caller, never the
  // raw template (the picker surface is out of scope here; the day-level URL is assembled
  // where the date is known).
  tileTemplate: '/api/basemap/cdse/tiles/{z}/{x}/{y}?dates={dates}',
  // Attribution is SINGLE-SOURCED from the server (/capabilities), never a frontend
  // literal — a test asserting a literal would pass against the bug.
  attribution: (cfg) => {
    const cap = cfg.providers.find((p) => p.id === 'cdse');
    return cap?.attribution ?? '';
  },
  available: (cfg) => providerConfigured(cfg, 'cdse'),
};

export const PROVIDER_REGISTRY: BasemapProvider[] = [
  OSM_PROVIDER,
  SATELLITE_PROVIDER,
  GOOGLE_PROVIDER,
  GOOGLE_SATELLITE_PROVIDER,
  PLANET_PROVIDER,
  CDSE_PROVIDER,
  LIGHT_PROVIDER,
];

export function normalizeMapsLoaderConfig(
  cfg: BasemapCapabilitiesResponse | MapsLoaderConfig,
): NormalizedMapsLoaderConfig {
  const satellite = (cfg as BasemapCapabilitiesResponse).satellite ?? {
    configured: false,
    tile_url: null,
    attribution: null,
  };

  // Back-compat: derive providers from legacy loader-config if /capabilities is unavailable.
  if (!('providers' in cfg)) {
    const legacy = cfg as MapsLoaderConfig;
    const providers: BasemapProviderCapability[] = [
      { id: 'osm', label: 'OpenStreetMap', auth: 'keyless', temporal: false, scope: 'all', configured: true },
      {
        id: 'satellite',
        label: i18n.t('map:selector.satellite'),
        auth: 'key',
        temporal: false,
        scope: 'all',
        configured: !!legacy.satellite?.configured,
      },
      {
        id: 'google',
        label: 'Google Maps',
        auth: 'key',
        temporal: false,
        scope: 'all',
        configured: !!legacy.configured,
      },
      {
        id: 'google-satellite',
        label: 'Google Satellite',
        auth: 'key',
        temporal: false,
        scope: 'all',
        configured: !!legacy.configured,
      },
      {
        id: 'planet',
        label: 'Planet',
        auth: 'key+user',
        temporal: true,
        scope: 'single-location',
        configured: false,
      },
    ];
    return { providers, satellite };
  }

  return {
    providers: (cfg as BasemapCapabilitiesResponse).providers ?? [],
    satellite,
  };
}

export function getAvailableBasemapOptions(
  cfg: NormalizedMapsLoaderConfig,
  scope: BasemapScope = 'all',
): Array<{ id: BasemapId; label: string; disabledReason?: string | null }> {
  return PROVIDER_REGISTRY
    .filter((p) => p.available(cfg, scope))
    .map((p) => ({
      id: p.id,
      label: p.label,
      disabledReason: cfg.providers.find((cap) => cap.id === p.id)?.disabled_reason ?? null,
    }));
}

export function templateWithYm(tpl: string, ym?: string): string {
  return tpl.includes('{ym}') ? tpl.replace('{ym}', encodeURIComponent(ym ?? '')) : tpl;
}

export function templateWithYear(tpl: string, year?: string): string {
  return tpl.includes('{year}') ? tpl.replace('{year}', encodeURIComponent(year ?? '')) : tpl;
}

/**
 * The default `dates` window for a day-granularity provider: a CLOSED RANGE ending on `asOf`.
 *
 * Why a range and not the date itself: measured against the live CDSE proxy, a single date
 * returns the NO-DATA tile far more often than not (six ordinary 2025 dates all returned the same
 * 5,308-byte empty tile), because a given day has an acquisition over a given tile only
 * occasionally. A range never did: the provider's own `priority: mostRecent` picks the best
 * acquisition inside the window. So a range is how you ask for "the most recent imagery there is"
 * without the client hunting for it date by date.
 *
 * The control therefore means AS OF this date, not ON this date, and the surface says so — a date
 * input labelled "on" that silently shows imagery from eleven days earlier would be a
 * quiet mislabelling.
 */
import { DAY_PROVIDER_MIN_DATE, type TemporalGranularity } from './temporalGranularity';

export const DAY_PROVIDER_LOOKBACK_DAYS = 28;

export function defaultDatesWindow(
  asOf: Date,
  lookbackDays = DAY_PROVIDER_LOOKBACK_DAYS,
  // The floor is the SERVER's `cdse_min_date`, served on /capabilities. The constant is
  // only a fallback for a server that does not send one — it is not the authority.
  minDate: string = DAY_PROVIDER_MIN_DATE,
): string {
  const end = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - lookbackDays);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  // The start is clamped at first light, and this is not an edge case. Clamping `asOf` alone is NOT
  // enough: a perfectly legal as-of date in the first 28 days after first light produces a window
  // whose START is BEFORE it, the server refuses the range with 400 IMPLAUSIBLE_DATES, and the map
  // goes grey with no error — a silent failure at the one date range the floor is meant to protect.
  // It is easy to miss because the floor looks correct: the input offers 2015-06-23, and it is the
  // lookback, not the input, that crosses the line.
  const startIso = iso(start) < minDate ? minDate : iso(start);
  return `${startIso}/${iso(end)}`;
}

export function templateWithDates(tpl: string, dates?: string): string {
  return tpl.includes('{dates}') ? tpl.replace('{dates}', encodeURIComponent(dates ?? '')) : tpl;
}

export function getSelectedStreamedBasemap(
  layer: BasemapId,
  cfg: NormalizedMapsLoaderConfig,
  scope: BasemapScope = 'all',
  ym?: string,
  year?: string,
  dates?: string,
): StreamedBasemap {
  const selected = PROVIDER_REGISTRY.find((p) => p.id === layer) ?? OSM_PROVIDER;
  if (!selected.available(cfg, scope)) {
    return {
      id: OSM_PROVIDER.id,
      label: OSM_PROVIDER.label,
      url: OSM_PROVIDER.tileTemplate,
      attribution: OSM_PROVIDER.attribution(cfg),
    };
  }
  return {
    id: selected.id,
    label: selected.label,
    url: templateWithYm(templateWithYear(templateWithDates(selected.tileTemplate, dates), year), ym),
    attribution: selected.attribution(cfg),
  };
}

export function resolveEffectiveBasemap(
  requested: BasemapId,
  cfg: NormalizedMapsLoaderConfig,
  _googleError = false,
  scope: BasemapScope = 'all',
): BasemapId {
  const selected = PROVIDER_REGISTRY.find((p) => p.id === requested);
  if (!selected || !selected.available(cfg, scope)) {
    return 'osm';
  }
  return requested;
}

/**
 * A SINGLE resolved render basemap consumed by BOTH the selector's
 * active id and the TileLayer url/attribution/maxNativeZoom. The returned
 * `id` is the EFFECTIVE id (post unavailability-substitution), so the selector
 * always reports exactly what renders — a substitution is never silent.
 */
export interface ResolvedRenderBasemap {
  id: BasemapId;
  url: string;
  attribution: string;
  maxNativeZoom: number;
  temporal: boolean;
  // union composition: temporal metadata rides WITH the single resolution so the
  // picker never needs a second provider lookup. Keyed on the EFFECTIVE
  // (post-substitution) resolution — the SAME join that yields id/url — so
  // selector, picker and TileLayer all share one resolution.
  temporalGranularity: TemporalGranularity;
  temporalValues: string[] | null;
  temporalRange: TemporalRange | null;
}

/**
 * Substitute the `[Year]` placeholder in a provider attribution with the year the imagery is
 * actually from.
 *
 * This is an attribution correctness fix, not cosmetic. Copernicus attribution is
 * literally of the form "Contains modified Copernicus Sentinel data [Year]", where the year names
 * the ACQUISITION. Rendering the bracket verbatim publishes an attribution that attributes
 * nothing: a reader sees a template where a legal notice should be, and the one fact the notice
 * exists to carry (which year's data this is) goes missing.
 *
 * The server single-sources the attribution STRING and owns the text. But only the CLIENT knows
 * which period the user picked, so the server cannot fill the bracket and the placeholder has to
 * survive to here. The template is the server's; the year is the client's.
 *
 * Falls back to the current year when no period is picked — an attribution with a plausible year
 * is correct far more often than a template, and dropping the notice is worse than either.
 */
export function attributionWithYear(attribution: string, period?: string | null): string {
  if (!attribution.includes('[Year]')) return attribution;
  // For a range, the year comes from the END, not the start. The provider resolves the window with
  // `PRIORITY=mostRecent`, so the imagery is the LATEST acquisition inside it. A 28-day window
  // ending in early January starts in the previous year (e.g. 2025-12-20/2026-01-17), so taking
  // the leading four characters names the year the imagery is LEAST likely to be from, giving a
  // confidently wrong notice for one month in twelve.
  const endOfPeriod = period && period.includes('/') ? period.split('/')[1] : period;
  const year =
    endOfPeriod && /^\d{4}/.test(endOfPeriod)
      ? endOfPeriod.slice(0, 4)
      : String(new Date().getUTCFullYear());
  return attribution.split('[Year]').join(year);
}

/**
 * The input floor for a provider, as the SERVER declares it.
 *
 * The floor is the configurable `cdse_min_date`; hardcoding it on the client would let a deployer
 * moving the config move one and leave the other, and the client would go on composing windows the
 * server refuses (400, grey map, no error). A comment saying the two "must agree" is not a
 * constraint. Same channel as `attribution`: one source, read not restated.
 */
export function providerMinDate(id: BasemapId, cfg: NormalizedMapsLoaderConfig): string {
  const capability = cfg.providers.find((c) => c.id === id);
  const served = (capability?.temporal_min_date ?? '').trim();
  return served || DAY_PROVIDER_MIN_DATE;
}

export function resolveRenderBasemap(
  requested: BasemapId,
  cfg: NormalizedMapsLoaderConfig,
  scope: BasemapScope = 'all',
  ym?: string,
  year?: string,
  dates?: string,
): ResolvedRenderBasemap {
  const selected = PROVIDER_REGISTRY.find((p) => p.id === requested) ?? OSM_PROVIDER;
  const provider = selected.available(cfg, scope) ? selected : OSM_PROVIDER;
  const capability = cfg.providers.find((c) => c.id === provider.id);
  const granularity = (capability?.temporal_granularity ?? 'month') as TemporalGranularity;
  const temporalValues = capability?.temporal_values ?? null;
  // ONE URL, built from the single resolution's template. Year-granularity
  // providers substitute {year}; month-granularity substitute {ym}; day-granularity
  // (CDSE) substitute {dates} (a closed YYYY-MM-DD/YYYY-MM-DD range or single date).
  // A period that is not picked leaves the raw template (the surface checks for that).
  const safeYear = granularity === 'year' ? clampYearToBounds(year ?? null, temporalValues) : undefined;
  const url = granularity === 'year'
    ? (safeYear ? templateWithYear(provider.tileTemplate, safeYear) : provider.tileTemplate)
    : granularity === 'day'
      ? templateWithDates(provider.tileTemplate, dates)
      : templateWithYm(provider.tileTemplate, ym);
  return {
    id: provider.id,
    url,
    // The period that was actually resolved into the URL above is the period the
    // attribution must name. Year -> the clamped year; day -> the dates window; otherwise the ym.
    attribution: attributionWithYear(
      provider.attribution(cfg),
      granularity === 'year' ? safeYear : granularity === 'day' ? dates : ym,
    ),
    maxNativeZoom: capability?.max_native_zoom ?? DEFAULT_MAX_NATIVE_ZOOM,
    temporal: provider.temporal,
    temporalGranularity: granularity,
    temporalValues,
    temporalRange: null,
  };
}

export function getProviderTemporal(id: BasemapId, cfg: NormalizedMapsLoaderConfig): ProviderTemporalContract {
  const provider = PROVIDER_REGISTRY.find((p) => p.id === id) ?? OSM_PROVIDER;
  const capability = cfg.providers.find((c) => c.id === provider.id);
  return {
    id: provider.id,
    tileTemplate: provider.tileTemplate,
    attribution: attributionWithYear(provider.attribution(cfg)),
    temporal: provider.temporal,
    temporalRange: null,
    temporalGranularity: capability?.temporal_granularity ?? 'month',
    temporalValues: capability?.temporal_values ?? null,
    maxNativeZoom: capability?.max_native_zoom ?? DEFAULT_MAX_NATIVE_ZOOM,   // config-driven
  };
}

// Config-derived overall map ceiling (self-tracks the backend config; NO static const — a
// pinned MAP_MAX_ZOOM would re-introduce a hardcoded ceiling divorced from config).
export function getMapMaxZoom(cfg: NormalizedMapsLoaderConfig): number {
  const maxima = cfg.providers.map((p) => p.max_native_zoom ?? DEFAULT_MAX_NATIVE_ZOOM);
  return maxima.length ? Math.max(...maxima) : DEFAULT_MAX_NATIVE_ZOOM;
}

// Global Leaflet max zoom that permits over-zoom.
// NOTE: this is deterministic, but not solely a function of cfg — it also reads the
// module-level PROVIDER_OVER_ZOOM_LEVELS map.
export function getMapMaxOverZoom(cfg: NormalizedMapsLoaderConfig): number {
  const maxima = cfg.providers.map((p) => {
    const nativeZoom = p.max_native_zoom ?? DEFAULT_MAX_NATIVE_ZOOM;
    const k = PROVIDER_OVER_ZOOM_LEVELS[p.id as BasemapId] ?? DEFAULT_OVER_ZOOM_LEVELS;
    return nativeZoom + k;
  });
  return maxima.length
    ? Math.max(...maxima)
    : DEFAULT_MAX_NATIVE_ZOOM + DEFAULT_OVER_ZOOM_LEVELS;
}

export function isYm(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function isYear(value: string): boolean {
  return /^\d{4}$/.test(value);
}

export function ymOf(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

// The DISPLAY form of a month. The store, the slider, the tile URL
// and every `onChange` keep the YYYY-MM the wire uses; the field's own text and the user guide
// show the DOT form because a stock mobile numeric keypad offers '.', not '-' (the
// same reason `parseYmEntry` accepts both). ONE derivation, so the placeholder, the field and
// the readout cannot disagree about which divider the UI expects.
export function ymToDot(ym: string): string {
  return ym.replace('-', '.');
}

export function compareYm(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function normalizeTemporalBounds(
  range: TemporalRange | null,
  floorYm: string,
  now: Date,
): TemporalRange {
  const min = isYm(floorYm) ? floorYm : '2016-01';
  const max = ymOf(now);
  const fallback = compareYm(min, max) <= 0 ? { min, max } : { min: max, max };

  if (!range || !isYm(range.min) || !isYm(range.max)) {
    return fallback;
  }

  if (compareYm(range.min, range.max) <= 0) {
    return range;
  }

  return { min: range.max, max: range.max };
}

export function clampYmToRange(value: string | null, bounds: TemporalRange): string | null {
  if (!value || !isYm(value)) return null;
  if (compareYm(value, bounds.min) < 0) return bounds.min;
  if (compareYm(value, bounds.max) > 0) return bounds.max;
  return value;
}

export function clampYearToBounds(value: string | null, values: string[] | null): string | null {
  if (!value || !isYear(value)) return null;
  if (!Array.isArray(values) || values.length === 0) return null;
  return values.includes(value) ? value : null;
}

export function ymIndex(ym: string): number {
  const [year, month] = ym.split('-').map(Number);
  return year * 12 + (month - 1);
}

export function indexToYm(index: number, bounds: TemporalRange): string {
  const n = ymIndex(bounds.min) + index;
  const year = Math.floor(n / 12);
  const month = String((n % 12) + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function ymSpan(bounds: TemporalRange): number {
  return ymIndex(bounds.max) - ymIndex(bounds.min);
}

// Accept a YYYY-MM month typed on a device whose keyboard cannot
// produce a hyphen — stock mobile numeric keypads expose '.', '/' or a space, not '-'.
// Any of those separators is NORMALISED to
// the '-' the store/slider/tile-URL already carry, so the field and the slider are ONE
// fact, not two facts hand-synced. The month stays 2-digit 01-12 — the exact
// grammar the slider and tile URL use — so accepting extra separators never widens the
// accepted month set (month overflow/underflow and 1-digit months stay refused).
export function parseYmEntry(raw: string): string | null {
  const m = /^(\d{4})[./\-\s](\d{2})$/.exec(raw);
  if (!m) return null;
  const month = Number(m[2]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return `${m[1]}-${m[2]}`;
}

export function parseYearEntry(raw: string): string | null {
  return isYear(raw) ? raw : null;
}

export function appendYm(url: string, ym: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}ym=${encodeURIComponent(ym)}`;
}
