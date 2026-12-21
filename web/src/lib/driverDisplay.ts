// SPDX-License-Identifier: Apache-2.0

// Controlled-vocabulary lookup maps (single source: web/src/locales/<lng>/common.json).
//
// The locale catalog is the SINGLE SOURCE of display labels. Never hardcode a
//      driver / analysis-tag / enum label in component logic.
// /api/meta.driver_labels is a NON-DISPLAY fallback only — used when the catalog
//      key is missing, and that path warns in DEV rather than leaking English silently.
// The enum key is the contract; the label is presentation. Nothing here sorts,
//      groups or compares on a label.
//
// Pure module — no React.

import { DRIVER_KEYS } from './drivers';

/** Minimal structural type for the i18next `t` returned by useTranslation(). */
export type Translate = (key: string, options?: any) => any;

/** Minimal structural type for an i18next instance (only what we read). */
export interface ResourceReader {
  getResourceBundle?: (lng: string, ns: string) => any;
  language?: string;
}

const NS = { ns: 'common' } as const;

/**
 * Resolve one catalog key, returning '' when it is genuinely absent.
 * i18next echoes the key path back on a miss (`returnEmptyString: false`), so an
 * empty `defaultValue` alone is not a reliable miss signal.
 */
function resolve(t: Translate, keyPath: string): string {
  const value = String(t(keyPath, { ...NS, defaultValue: '' }) ?? '');
  return value && value !== keyPath ? value : '';
}

/**
 * `dominant_driver_key` is `null` for the two no-dominant-driver states, so a
 * key reaching a lookup may be null/undefined/'' at runtime whatever the TS type says.
 * Never compose `drivers.<null>.label` — guard at the boundary instead.
 */
function isDriverKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0;
}

function devWarn(message: string): void {
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console
    console.warn(`[i18n:controlled-vocab] ${message}`);
  }
}

/**
 * Reproduce Python's `round()` (banker's rounding, half-to-even) so a displayed
 * percentage never shifts away from the backend-composed value.
 */
export function roundLikePython(value: number): number {
  const floor = Math.floor(value);
  if (value - floor === 0.5) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

/**
 * Driver label by stable enum key. Catalog first; `/api/meta` labels are the
 * non-display fallback; the raw key is the last resort.
 */
export function driverLabel(
  t: Translate,
  key: string,
  apiLabels: Record<string, string> = {},
): string {
  if (!isDriverKey(key)) {
    devWarn(`driverLabel called with a non-key (${String(key)}) — rendering nothing`);
    return '';
  }
  const value = resolve(t, `drivers.${key}.label`);
  if (value) return value;
  devWarn(`missing catalog key drivers.${key}.label — falling back to /api/meta label`);
  return apiLabels[key] ?? key;
}

/** Driver long-form description (info-chip body) by stable enum key. */
export function driverDescription(t: Translate, key: string): string {
  if (!isDriverKey(key)) {
    devWarn(`driverDescription called with a non-key (${String(key)}) — rendering nothing`);
    return '';
  }
  const value = resolve(t, `drivers.${key}.description`);
  if (value) return value;
  devWarn(`missing catalog key drivers.${key}.description`);
  return '';
}

/** `Record<enumKey, localized label>` for every DRIVER_KEYS member (pie legend, etc.). */
export function driverLabelMap(
  t: Translate,
  apiLabels: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of DRIVER_KEYS) out[key] = driverLabel(t, key, apiLabels);
  return out;
}

/** The subset of a results row `formatDominantDriver` reads. */
export interface DominantDriverSource {
  dominant_driver?: string | null;
  dominant_driver_key?: string | null;
  dominant_share?: number | null;
  is_mixed?: boolean | null;
  is_none?: boolean | null;
  is_tie?: boolean | null;
}

/**
 * Localized dominant-driver line, composed FE-side from the enum key + share
 * (the backend's pre-composed English string stays the export/fallback path).
 * Returns null when the row carries no dominant-driver value at all.
 */
export function formatDominantDriver(
  t: Translate,
  row: DominantDriverSource | null | undefined,
  apiLabels: Record<string, string> = {},
): string | null {
  if (!row || row.dominant_driver == null) return null;
  if (row.is_tie) return String(t('drivers.dominant.mixedTie', NS));

  const key = row.dominant_driver_key;
  if (!isDriverKey(key)) {
    // The backend sends `dominant_driver_key: null` for BOTH no-dominant-driver
    // states, so the absent key alone does NOT mean 'None detected'. `is_tie` is optional
    // on the wire (Post2020Row.is_tie?, LocationDetail.is_tie?), so a tie whose flag did
    // not survive would otherwise render as 'None detected' — a silently wrong state in
    // every locale. Precedence: explicit flags first, then the drivers.py invariant that
    // `dominant_share` is null ONLY for 'None detected'.
    if (row.is_none) return String(t('drivers.dominant.noneDetected', NS));
    return row.dominant_share == null
      ? String(t('drivers.dominant.noneDetected', NS))
      : String(t('drivers.dominant.mixedTie', NS));
  }

  const label = driverLabel(t, key, apiLabels);
  const pct = roundLikePython((row.dominant_share ?? 0) * 100);
  const templateKey = row.is_mixed ? 'drivers.dominant.mixedTop' : 'drivers.dominant.single';
  return String(t(templateKey, { ...NS, label, pct }));
}

/** Analysis-tag label (`post2020` / `alerts`); unknown tag → raw value + DEV warn. */
export function analysisTagLabel(t: Translate, tag: string): string {
  const value = resolve(t, `analysisTags.${tag}`);
  if (value) return value;
  devWarn(`missing catalog key analysisTags.${tag} — rendering the raw value`);
  return tag;
}

/** Class-(c) enum label (`phase` / `status` / `providerStatus`); unknown → raw value. */
export function enumLabel(t: Translate, group: string, value: string): string {
  const translated = resolve(t, `enums.${group}.${value}`);
  if (translated) return translated;
  devWarn(`missing catalog key enums.${group}.${value} — rendering the raw value`);
  return value;
}

/**
 * Research-validation notice: true when this locale still carries at least one
 * machine-translated `drivers.*` group marked `research_validated: false`.
 * Derived from `_meta.controlledVocab` — NOT hardcoded per language, so flipping a
 * group to `research_validated: true` removes the notice with no code change.
 * English carries no `_meta` block, so it is never pending.
 */
export function driversResearchValidationPending(
  i18nInstance: ResourceReader | null | undefined,
  lng?: string,
): boolean {
  const language = lng ?? i18nInstance?.language ?? 'en';
  const bundle = i18nInstance?.getResourceBundle?.(language, 'common');
  const vocab = bundle?._meta?.controlledVocab;
  if (!vocab || typeof vocab !== 'object') return false;
  return Object.entries(vocab as Record<string, any>).some(
    ([group, entry]) =>
      group.startsWith('drivers.') && entry?.mt === true && entry?.research_validated === false,
  );
}
