// SPDX-License-Identifier: Apache-2.0

import type { BasemapId } from './basemaps';
import { DEFAULT_THEME_PACK, isHexColor, isThemePack } from './palette';
import { DEFAULT_STROKE_STYLE, isStrokeStyle, type StrokeStyle } from './mapStrokeStyles';
import { MAP_GROUP_PROFILES, type MapGroupId } from './mapGroups';
import { emitPrefsChange } from './prefsChange';

/** The one place a group's storage suffix is applied: absent group = the unsuffixed (today's) key. */
function groupKey(base: string, group?: MapGroupId): string {
  return group ? base + MAP_GROUP_PROFILES[group].prefsSuffix : base;
}

const MAP_LAYER_KEY = 'lucanalytics.mapLayer';
export type MapLayer = BasemapId;

/** The stored basemap for a group, or null when none was ever chosen (osm itself is a stored value). */
export function getStoredMapLayer(group?: MapGroupId): MapLayer | null {
  try {
    const value = localStorage.getItem(groupKey(MAP_LAYER_KEY, group));
    return value === 'osm' || value === 'google' || value === 'google-satellite' || value === 'satellite' || value === 'planet' || value === 'cdse' || value === 'light'
      ? value
      : null;
  } catch {
    return null;
  }
}

export function getMapLayer(group?: MapGroupId): MapLayer {
  return getStoredMapLayer(group) ?? 'osm'; // private mode / disabled storage / absent → default OSM
}

export function setMapLayer(layer: MapLayer, group?: MapGroupId): void {
  try {
    localStorage.setItem(groupKey(MAP_LAYER_KEY, group), layer);
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const LAYER_OPACITY_KEY = 'lucanalytics.layerOpacity';

export function getLayerOpacities(group?: MapGroupId): Record<string, number> {
  try {
    const raw = localStorage.getItem(groupKey(LAYER_OPACITY_KEY, group));
    if (!raw) return {};

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const out: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      if (value < 0 || value > 1) continue;
      out[id] = value;
    }

    return out;
  } catch {
    return {};
  }
}

export function setLayerOpacity(id: string, value: number, group?: MapGroupId): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) return;
  try {
    localStorage.setItem(
      groupKey(LAYER_OPACITY_KEY, group),
      JSON.stringify({
        ...getLayerOpacities(group),
        [id]: value,
      }),
    );
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const LAYER_COLOR_KEY = 'lucanalytics.layerColor';

/**
 * Per-layer user-selected stroke colors. Follows
 * the `getLayerOpacities` pattern: try/catch, corrupt/absent/malformed values
 * fall back to the registry hue, private-mode safe. Any `#rrggbb`
 * colour is kept; only a malformed value is treated as absent.
 */
export function getLayerColors(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LAYER_COLOR_KEY);
    if (!raw) return {};

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isHexColor(value)) continue;
      out[id] = value.toLowerCase();
    }

    return out;
  } catch {
    return {};
  }
}

export function setLayerColor(id: string, hex: string): void {
  if (!isHexColor(hex)) return;
  try {
    localStorage.setItem(
      LAYER_COLOR_KEY,
      JSON.stringify({
        ...getLayerColors(),
        [id]: hex.toLowerCase(),
      }),
    );
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const STROKE_STYLE_KEY = 'lucanalytics.strokeStyle';

/** The Style sheet's boundary width, halo width and halo opacity. Absent, corrupt or off-menu => the default. */
export function getStrokeStyle(): StrokeStyle {
  try {
    const raw = localStorage.getItem(STROKE_STYLE_KEY);
    if (!raw) return { ...DEFAULT_STROKE_STYLE };
    const parsed: unknown = JSON.parse(raw);
    return isStrokeStyle(parsed)
      ? { boundaryWidth: parsed.boundaryWidth, haloWidth: parsed.haloWidth, haloOpacity: parsed.haloOpacity }
      : { ...DEFAULT_STROKE_STYLE };
  } catch {
    return { ...DEFAULT_STROKE_STYLE };
  }
}

export function setStrokeStyle(style: StrokeStyle): void {
  if (!isStrokeStyle(style)) return;
  try {
    localStorage.setItem(
      STROKE_STYLE_KEY,
      JSON.stringify({ boundaryWidth: style.boundaryWidth, haloWidth: style.haloWidth, haloOpacity: style.haloOpacity }),
    );
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const THEME_PACK_KEY = 'lucanalytics.themePack';

/** The quick-pick theme pack. Absent, corrupt or malformed => the default pack. */
export function getThemePack(): string[] {
  try {
    const raw = localStorage.getItem(THEME_PACK_KEY);
    if (!raw) return [...DEFAULT_THEME_PACK];
    const parsed: unknown = JSON.parse(raw);
    return isThemePack(parsed) ? parsed.map((hex) => hex.toLowerCase()) : [...DEFAULT_THEME_PACK];
  } catch {
    return [...DEFAULT_THEME_PACK];
  }
}

export function setThemePack(pack: readonly string[]): void {
  if (!isThemePack(pack)) return;
  try {
    localStorage.setItem(THEME_PACK_KEY, JSON.stringify(pack.map((hex) => hex.toLowerCase())));
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const LAYER_VISIBLE_KEY = 'lucanalytics.layerVisible';

/**
 * Per-layer toggle visibility. Follows the `getLayerOpacities`
 * pattern: try/catch, corrupt/non-object values degrade to empty, private-mode
 * safe. Absent/corrupt entries simply carry no value (the caller defaults to
 * the registry `visible`).
 */
export function getLayerVisibilities(group?: MapGroupId): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(groupKey(LAYER_VISIBLE_KEY, group));
    if (!raw) return {};

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const out: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'boolean') continue;
      out[id] = value;
    }

    return out;
  } catch {
    return {};
  }
}

export function setLayerVisibility(id: string, value: boolean, group?: MapGroupId): void {
  try {
    localStorage.setItem(
      groupKey(LAYER_VISIBLE_KEY, group),
      JSON.stringify({
        ...getLayerVisibilities(group),
        [id]: value,
      }),
    );
    emitPrefsChange();
  } catch {
    /* no-op */
  }
}

const SHOW_PIXEL_BOUNDARIES_KEY = 'lucanalytics.showPixelBoundaries';
// The vizgrid "Show density" preference (a
// preference beside "Show cell boundaries", NOT part of the Map key template format).
const SHOW_DENSITY_KEY = 'lucanalytics.showDensity';
const DRIVERS_EXPANDED_KEY = 'lucanalytics.driversExpanded';
const LANGUAGE_KEY = 'lucanalytics.language';

export function getShowPixelBoundaries(): boolean {
  try {
    return localStorage.getItem(SHOW_PIXEL_BOUNDARIES_KEY) === 'true';
  } catch {
    return false; // private mode / disabled storage → default hidden
  }
}

export function setShowPixelBoundaries(value: boolean): void {
  try {
    localStorage.setItem(SHOW_PIXEL_BOUNDARIES_KEY, value ? 'true' : 'false');
    emitPrefsChange();
  } catch {
    /* no-op — non-fatal preference */
  }
}

/** "Show density", DEFAULT ON. Unlike the cell
 *  boundaries toggle, an absent or unreadable preference means density IS shown. */
export function getShowDensity(): boolean {
  try {
    return localStorage.getItem(SHOW_DENSITY_KEY) !== 'false';
  } catch {
    return true; // private mode / disabled storage → the default
  }
}

export function setShowDensity(value: boolean): void {
  try {
    localStorage.setItem(SHOW_DENSITY_KEY, value ? 'true' : 'false');
  } catch {
    /* no-op — non-fatal preference */
  }
}

export function getDriversExpanded(): boolean {
  try {
    const value = localStorage.getItem(DRIVERS_EXPANDED_KEY);
    if (value === 'false') return false;
    if (value === 'true') return true;
    return true; // absent/corrupt → default expanded
  } catch {
    return true; // private mode / disabled storage → default expanded
  }
}

export function setDriversExpanded(value: boolean): void {
  try {
    localStorage.setItem(DRIVERS_EXPANDED_KEY, value ? 'true' : 'false');
  } catch {
    /* ignore quota/availability errors — non-fatal preference */
  }
}

const EF_GASES_EXPANDED_KEY = 'lucanalytics.efGasesExpanded';

/** The emissions factor tab's gas columns (CO2 | CH4 | N2O) after the Total; collapsed by default. */
export function getEfGasesExpanded(): boolean {
  try {
    return localStorage.getItem(EF_GASES_EXPANDED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setEfGasesExpanded(value: boolean): void {
  try {
    localStorage.setItem(EF_GASES_EXPANDED_KEY, value ? 'true' : 'false');
  } catch {
    /* ignore quota/availability errors — non-fatal preference */
  }
}

const MAP_KEY_TEMPLATE_SEQ_KEY = 'lucanalytics.mapKeyTemplateSeq';
const MAP_KEY_TEMPLATE_SEQ_MIN = 1;
const MAP_KEY_TEMPLATE_SEQ_MAX = 9999;

/**
 * Map-key templates: next `mapkey_####.mpky` sequence to use (1..9999).
 * Absent/corrupt/disabled storage → 1 (the save still succeeds, falling back
 * to mapkey_0001.mpky on the next save). Same swallow-and-continue posture as
 * every other pref in this module.
 */
export function getMapKeyTemplateSeq(): number {
  try {
    const raw = localStorage.getItem(MAP_KEY_TEMPLATE_SEQ_KEY);
    if (raw == null) return MAP_KEY_TEMPLATE_SEQ_MIN;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < MAP_KEY_TEMPLATE_SEQ_MIN || parsed > MAP_KEY_TEMPLATE_SEQ_MAX) {
      return MAP_KEY_TEMPLATE_SEQ_MIN;
    }
    return parsed;
  } catch {
    return MAP_KEY_TEMPLATE_SEQ_MIN;
  }
}

export function setMapKeyTemplateSeq(next: number): void {
  if (!Number.isInteger(next) || next < MAP_KEY_TEMPLATE_SEQ_MIN || next > MAP_KEY_TEMPLATE_SEQ_MAX) return;
  try {
    localStorage.setItem(MAP_KEY_TEMPLATE_SEQ_KEY, String(next));
  } catch {
    /* no-op — non-fatal preference */
  }
}

export function getLanguage(): string | null {
  try {
    return localStorage.getItem(LANGUAGE_KEY);
  } catch {
    return null; // private mode / disabled storage → no stored pref
  }
}

export function setLanguage(lng: string): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, lng);
  } catch {
    /* no-op — non-fatal preference */
  }
}

const ACTIVE_MAP_KEY_TEMPLATE_KEY = 'lucanalytics.activeMapKeyTemplate';
/** The pointer key of a group (absent group = the Post key, which is today's key). */
const activeKey = (group?: MapGroupId): string => groupKey(ACTIVE_MAP_KEY_TEMPLATE_KEY, group);

/**
 * Active-template persistence. ONE record per analysis group (the Post key is today's key), in the
 * `lucanalytics.mapLayer` neighbourhood, storing the ACTIVE template's identity
 * (`name`) plus ONLY the three newer dimensions (basemap / lossYears /
 * alertRange). Visibility/opacity/color/boundaries are ALREADY persisted
 * separately (MapLayers.tsx), so re-storing them here would create a second
 * source of truth. No per-List / per-Location key — this is the single global record.
 *
 * Follows the sequence-pref idiom above exactly: try/catch, validate,
 * corrupt/absent ⇒ `null`, private-mode safe, never throws.
 */
export interface ActiveMapKeyTemplate {
  name: string;
  basemap?: BasemapId;
  lossYears?: number[];
  alertRange?: { start: string; end: string } | null;
}

const ACTIVE_BASEMAP_IDS: ReadonlySet<string> = new Set<string>([
  'osm',
  'satellite',
  'google',
  'google-satellite',
  'planet',
  'cdse',
  'light',
]);

/** strict real 'YYYY-MM-DD' date: rejects 2024-13-45 / 2024-99-99 so a
 *  corrupt or hand-edited record degrades to null instead of feeding invalid
 *  grid params. Mirrors the template parser's own validator. */
function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const yr = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  const daysInMonth = new Date(Date.UTC(yr, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return false;
  return true;
}

function isActiveRecord(value: unknown): value is ActiveMapKeyTemplate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.name !== 'string') return false;
  if (rec.basemap !== undefined) {
    if (typeof rec.basemap !== 'string' || !ACTIVE_BASEMAP_IDS.has(rec.basemap)) return false;
  }
  if (rec.lossYears !== undefined) {
    if (!Array.isArray(rec.lossYears)
      || !rec.lossYears.every((v) => typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v))) {
      return false;
    }
  }
  if (rec.alertRange !== undefined && rec.alertRange !== null) {
    const ar = rec.alertRange as Record<string, unknown>;
    if (typeof ar !== 'object' || Array.isArray(ar)) return false;
    // Strict real dates, not just string + start<=end, so corrupt
    // records (2024-13-45 / 2024-99-99) degrade to null instead of shipping
    // invalid alert params to the grid query.
    if (!isValidDateString(ar.start) || !isValidDateString(ar.end)) return false;
    if (ar.start > ar.end) return false;
  }
  return true;
}

export function getActiveMapKeyTemplate(group?: MapGroupId): ActiveMapKeyTemplate | null {
  try {
    const raw = localStorage.getItem(activeKey(group));
    if (raw == null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null; // corrupt JSON ⇒ treat as absent
    }
    if (!isActiveRecord(parsed)) return null;
    return parsed;
  } catch {
    return null; // private mode / disabled storage → no active template
  }
}

// --- THE ACTIVE POINTER IS OBSERVABLE ---------------------------------------------------------------------------------
// WHY THIS EXISTS. The Configuration chip reads the configuration IN USE, and applying a saved
// configuration or loading a `.mpky` file must update the chip AT ONCE, with no reopen. The pointer writer
// writes localStorage; without an emit, a chip that read the pointer at render time could only refresh when some
// UNRELATED state happened to change — it would look correct in a test that re-rendered for another reason and
// stale in the product.
// THE PATTERN IS `savedMapKeyTemplates.ts`'s: the snapshot is cached against the RAW
// STORED STRING, so correctness never depends on a writer remembering to emit (a `localStorage.clear()` — the test
// setup does exactly that — invalidates the cache by changing the bytes), and `emit` is purely a notification.
// The record is re-parsed into a FRESH OBJECT on every read, and React compares snapshots with `Object.is`, so the
// cache is also what keeps the reference stable between mutations.
type ActiveTemplateListener = () => void;
const ACTIVE_POINTER_KEYS: string[] = (Object.keys(MAP_GROUP_PROFILES) as MapGroupId[]).map((g) => activeKey(g));
const activeTemplateListeners = new Set<ActiveTemplateListener>();
/** One cache per pointer key, so each group's snapshot keeps a stable reference of its own. */
const activeTemplateCaches = new Map<string, { raw: string | null; value: ActiveMapKeyTemplate | null }>();

/** `getSnapshot` for `useSyncExternalStore`. Stable reference between mutations, and never a value that is no longer
 *  stored — see the cache-key reasoning above. */
export function getActiveMapKeyTemplateSnapshot(group?: MapGroupId): ActiveMapKeyTemplate | null {
  const key = activeKey(group);
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    raw = null; // private mode / disabled storage — the same answer getActiveMapKeyTemplate() gives
  }
  const cached = activeTemplateCaches.get(key);
  if (cached && cached.raw === raw && cached.value !== null) return cached.value;
  const value = getActiveMapKeyTemplate(group);
  activeTemplateCaches.set(key, { raw, value });
  return value;
}

/** Subscribe to active-pointer changes. Returns the unsubscribe, as `useSyncExternalStore` requires. */
export function subscribeActiveMapKeyTemplate(listener: ActiveTemplateListener): () => void {
  activeTemplateListeners.add(listener);
  return () => {
    activeTemplateListeners.delete(listener);
  };
}

/** Invalidate, THEN notify: a listener notified mid-write must read the NEW value. */
function emitActiveMapKeyTemplate(): void {
  activeTemplateCaches.clear();
  for (const listener of Array.from(activeTemplateListeners)) listener();
}

// Cross-tab agreement, the same limb `savedMapKeyTemplates.ts` carries: another tab writing this key fires `storage`
// here, and `key === null` is a whole-storage clear, which also invalidates us.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === null || ACTIVE_POINTER_KEYS.includes(event.key)) emitActiveMapKeyTemplate();
  });
}

export function setActiveMapKeyTemplate(rec: ActiveMapKeyTemplate, group?: MapGroupId): void {
  try {
    localStorage.setItem(activeKey(group), JSON.stringify(rec));
    // INSIDE the try and AFTER the write: a `setItem` that threw changed nothing, so it must not notify anyone.
    emitActiveMapKeyTemplate();
  } catch {
    /* no-op — non-fatal preference */
  }
}

/** Forget the active configuration. THE ONLY WAY the pointer is cleared, so no surface is left naming a
 *  configuration that is no longer saved. Same write-then-notify pattern as `setActiveMapKeyTemplate`: the
 *  `removeItem` that throws changed nothing and so notifies nobody. */
export function clearActiveMapKeyTemplate(group?: MapGroupId): void {
  try {
    localStorage.removeItem(activeKey(group));
    emitActiveMapKeyTemplate();
  } catch {
    /* no-op — non-fatal preference */
  }
}

const IMPORT_REVIEW_PAGE_SIZE_KEY = 'lucanalytics.importReviewPageSize';
export const IMPORT_REVIEW_PAGE_SIZES = [10, 25, 50] as const;
export const DEFAULT_IMPORT_REVIEW_PAGE_SIZE = 25;

/**
 * The import review table's rows-per-page preference. Only the three sizes the operator asked for are
 * accepted; an absent, corrupt ("abc"), off-menu (7) or unreadable (private mode) value falls back to 25.
 * Same swallow-and-continue posture as every other pref in this module.
 */
export function getImportReviewPageSize(): number {
  try {
    const raw = localStorage.getItem(IMPORT_REVIEW_PAGE_SIZE_KEY);
    if (raw == null) return DEFAULT_IMPORT_REVIEW_PAGE_SIZE;
    const parsed = Number(raw);
    return (IMPORT_REVIEW_PAGE_SIZES as readonly number[]).includes(parsed)
      ? parsed
      : DEFAULT_IMPORT_REVIEW_PAGE_SIZE;
  } catch {
    return DEFAULT_IMPORT_REVIEW_PAGE_SIZE;
  }
}

export function setImportReviewPageSize(size: number): void {
  if (!(IMPORT_REVIEW_PAGE_SIZES as readonly number[]).includes(size)) return;
  try {
    localStorage.setItem(IMPORT_REVIEW_PAGE_SIZE_KEY, String(size));
  } catch {
    /* no-op — non-fatal preference */
  }
}

const LIST_TABLE_PAGE_SIZE_KEY = 'lucanalytics.listTablePageSize';
/** The rows-per-page choices for the LIST page's per-location tables (Post-2020 results, Recent
 *  Disturbance Alerts). The review page keeps its own menu (10/25/50): a list is read to compare
 *  locations, so its floor is the larger 50. */
export const LIST_TABLE_PAGE_SIZES = [50, 100] as const;
export const DEFAULT_LIST_TABLE_PAGE_SIZE = 50;

/**
 * The list page's rows-per-page preference, shared by every per-location table on it (one choice, not
 * one per tab). Only the two offered sizes are accepted; an absent, corrupt ("abc"), off-menu (25) or
 * unreadable (private mode) value falls back to 50. Same swallow-and-continue posture as every other
 * pref in this module.
 */
export function getListTablePageSize(): number {
  try {
    const raw = localStorage.getItem(LIST_TABLE_PAGE_SIZE_KEY);
    if (raw == null) return DEFAULT_LIST_TABLE_PAGE_SIZE;
    const parsed = Number(raw);
    return (LIST_TABLE_PAGE_SIZES as readonly number[]).includes(parsed)
      ? parsed
      : DEFAULT_LIST_TABLE_PAGE_SIZE;
  } catch {
    return DEFAULT_LIST_TABLE_PAGE_SIZE;
  }
}

export function setListTablePageSize(size: number): void {
  if (!(LIST_TABLE_PAGE_SIZES as readonly number[]).includes(size)) return;
  try {
    localStorage.setItem(LIST_TABLE_PAGE_SIZE_KEY, String(size));
  } catch {
    /* no-op — non-fatal preference */
  }
}
